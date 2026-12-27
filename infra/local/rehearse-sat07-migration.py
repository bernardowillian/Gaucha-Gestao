#!/usr/bin/env python3
"""Regressão SAT-M01: históricos SAT-07 publicados antes da migration continuam conferindo.

Sobe um Compose próprio e vazio na CI, importa os ZIPs sintéticos v1 e v2 sem a migration
dos modelos de formulário, aplica a migration e repete prévia, reserva e publicação.
"""

import io
import json
import os
import re
import runpy
import secrets
import subprocess
import sys
import traceback
from pathlib import Path
from uuid import uuid4
from zipfile import ZipFile

import httpx
import psycopg
from sat05_runtime_proof import account, expect, http, sql

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1] / "apps/satisfaction"
sys.path.extend([str(ROOT), str(ROOT / "tests")])

MIGRATION = "20261224120000"


def verify(project, apply_rest):
    from sat07 import Importer, build_plan, checked_package, local_storage, sha
    from test_sat07_transfer import package

    unit, actor = str(uuid4()), str(uuid4())
    email, password, secret = (
        f"satm01-{actor}@example.test",
        secrets.token_hex(20),
        secrets.token_hex(32),
    )
    assert sql(project, "select to_regclass('satisfaction.form_models') is null") == "t"
    account(project, actor, email, password)
    sql(
        project,
        f"""begin;
      update satisfaction_control.settings set enabled=true;
      insert into core.units(id,code,name) values ('{unit}','SATM01-HISTORY','Unidade sintética');
      insert into private.identity_credentials(user_id,state) values ('{actor}','active');
      insert into core.user_role_assignments(user_id,role_id,scope_type)
        select '{actor}',id,'global' from core.roles where key='platform_administrator';
      alter role satisfaction_history_login login password '{secret}';
      commit;""",
    )
    token = json.loads(
        expect(
            http(
                "/auth/v1/token?grant_type=password",
                method="POST",
                payload={"email": email, "password": password},
            ),
            200,
            "login SAT-M01",
        )
    )["access_token"]

    def state(rid):
        """Recibo gravado, hash atual e contagens do que foi incorporado."""
        return sql(
            project,
            f"""select jsonb_build_object(
              'transfer',(select to_jsonb(t) from satisfaction_history.transfers t where id='{rid}'),
              'snapshot',satisfaction_history.snapshot('{rid}'),
              'researches',(select count(*) from satisfaction.researches where id='{rid}'),
              'forms',(select count(*) from satisfaction.forms where research_id='{rid}'),
              'answers',(select count(*) from satisfaction.answers where research_id='{rid}'),
              'objects',(select count(*) from storage.objects o join satisfaction_history.assets a
                on a.bucket=o.bucket_id and a.name=o.name where a.transfer='{rid}'),
              'audit',(select count(*) from core.system_audit_log where entity_id='{rid}'))""",
        )

    def mutate(statement):
        # Alteração direta, fora das regras da aplicação, somente neste banco descartável.
        sql(project, f"begin; set local session_replication_role=replica; {statement}; commit;")

    def refused(call, fragment):
        try:
            call()
        except psycopg.Error as error:
            assert fragment in str(error), error.sqlstate
            return
        raise AssertionError("Divergência aceita")

    with (
        psycopg.connect(
            host="127.0.0.1",
            port=54322,
            dbname="postgres",
            user="satisfaction_history_login",
            password=secret,
            autocommit=True,
        ) as db,
        httpx.Client(
            headers={"Authorization": "Bearer " + token, "Accept-Encoding": "identity"},
            trust_env=False,
            timeout=30,
        ) as client,
    ):
        importer = Importer(db, client, local_storage(), unit)
        imported = []
        for version in (1, 2):
            data = package(version).getvalue()
            confirm = importer.execute(io.BytesIO(data))["confirmation"]
            receipt = importer.execute(io.BytesIO(data), confirm)["receipt"]
            rid = receipt["research"]
            imported.append((version, data, confirm, receipt, state(rid)))

        apply_rest()

        for version, data, confirm, receipt, before in imported:
            rid = receipt["research"]
            # Recibo, hashes e dados iguais aos gravados antes da migration.
            assert state(rid) == before, f"v{version}: estado alterado pela migration"
            assert json.loads(before)["snapshot"] == receipt["state"]
            # Controle: com a coluna nova no hash, o recibo deixaria de conferir.
            naive = sql(
                project,
                f"""select encode(sha256(convert_to(encode(sha256(convert_to(to_jsonb(x)::text,'UTF8')),'hex'),'UTF8')),'hex')
                  from satisfaction.researches x where id='{rid}'""",
            )
            assert naive != receipt["state"]["researches"]

            _, plan, _ = build_plan(*checked_package(io.BytesIO(data)), unit)
            request = dict(id=rid, package=sha(data), plan=plan, confirmation=confirm)
            assert importer.execute(io.BytesIO(data)) == {"receipt": receipt}  # prévia
            assert importer.execute(io.BytesIO(data), confirm) == {"receipt": receipt}  # reserva
            assert importer.call("publish", **request) == {"receipt": receipt}
            assert state(rid) == before, f"v{version}: repetição alterou dados"

            name = sql(project, f"select name from satisfaction.researches where id='{rid}'")
            answer = sql(
                project,
                f"""select form_id||' '||indicator||' '||version from satisfaction.answers
                  where research_id='{rid}' order by 1 limit 1""",
            ).split()
            target = f"form_id='{answer[0]}' and indicator='{answer[1]}'"
            for change, revert in (
                (
                    f"update satisfaction.researches set name=name||' alterada' where id='{rid}'",
                    f"update satisfaction.researches set name='{name}' where id='{rid}'",
                ),
                (
                    f"update satisfaction.answers set version=version+1 where {target}",
                    f"update satisfaction.answers set version={answer[2]} where {target}",
                ),
                (
                    f"update satisfaction.researches set form_model='modelo_02' where id='{rid}'",
                    f"update satisfaction.researches set form_model='modelo_01' where id='{rid}'",
                ),
            ):
                mutate(change)
                refused(lambda: importer.call("preview", **request), "Estado incorporado divergente")
                mutate(revert)
                assert importer.call("preview", **request) == {"receipt": receipt}

        # Modelo 02: habilitado para pesquisas novas, continua fora da importação histórica.
        assert sql(project, "select available from satisfaction.form_models where code='modelo_02'") == "t"
        response = http(
            "/rest/v1/rpc/sat04_save_research",
            method="POST",
            token=token,
            payload={
                "p_name": "Modelo 02 sintético",
                "p_competence": "2087-01-01",
                "p_unit": unit,
                "p_model": "modelo_02",
            },
        )
        assert response[0] == 200, response[0]

        def other_catalog(rows):
            rows["survey_indicators"][0].update(code="m02_variedade", label="Variedade do cardápio")

        try:
            checked_package(package(change=other_catalog))
        except ValueError:
            pass
        else:
            raise AssertionError("Pacote com catálogo do Modelo 02 aceito")

        def distinct(rows):
            name = "Histórica sintética modelo 02"
            rows["survey_campaigns"][0].update(name=name, name_key=name.casefold(), closed_at=None)

        def origin(manifest, _files):
            manifest["provenance"]["origin"]["installation"] = uuid4().hex

        # Plano adulterado no terminal: o banco recusa a publicação inteira.
        data = package(
            2, change=distinct, alter=origin, suffix=b"\n%" + uuid4().hex.encode() + b"\n%%EOF\n"
        ).getvalue()
        rid, plan, content = build_plan(*checked_package(io.BytesIO(data)), unit)
        for answer in plan["answers"]:
            if answer["indicator"] == "apresentacao":
                answer["indicator"] = "m02_apresentacao"
        scope = dict(id=rid, package=sha(data))
        confirm = importer.call("preview", **scope, plan=plan, confirmation=None)["confirmation"]
        importer.call("reserve", **scope, plan=plan, confirmation=confirm)
        with ZipFile(io.BytesIO(data)) as archive:
            for asset in plan["assets"]:
                importer.transfer(archive, asset, content[asset["id"]], scope)
        try:
            importer.call("publish", **scope, plan=plan, confirmation=confirm)
        except psycopg.Error as error:
            refusal = error.sqlstate
        else:
            raise AssertionError("Histórico com indicador do Modelo 02 publicado")
        assert (
            sql(
                project,
                f"""select (select count(*) from satisfaction.researches where id='{rid}')
                  +(select count(*) from satisfaction.answers where research_id='{rid}')
                  +(select count(*) from satisfaction_history.transfers where id='{rid}'
                      and published_at is not null)""",
            )
            == "0"
        )
        print(
            "PASS SAT-M01 histórico: v1/v2 anteriores à migration com hashes e recibos iguais,"
            " prévia, reserva e publicação idempotentes, divergências detectadas,"
            f" Modelo 02 habilitado e recusado no histórico ({refusal})."
        )


def main():
    project = os.environ.get("GG_IDENTITY_CI_PROJECT", "")
    if (
        os.environ.get("CI") != "true"
        or os.environ.get("GITHUB_ACTIONS") != "true"
        or not re.fullmatch(r"gg-identity-ci-\d+-\d+", project)
    ):
        raise SystemExit("Use exclusivamente o runner de CI descartável.")
    temporary = Path(os.environ["RUNNER_TEMP"]).resolve(strict=True)
    credentials = temporary / "gg-satm01-ci.env"
    identity = temporary / "gg-satm01-runtime-ci.env"
    local = runpy.run_path(str(HERE / "local-dev.py"))
    local["generate"](credentials, [54321, 54322, 54323])
    db_password = secrets.token_hex(32)
    local["private_file"](
        identity,
        f"GG_IDENTITY_DATABASE_URL=postgres://gg_identity:{db_password}@db:5432/postgres\n".encode(),
    )
    base = ["docker", "compose", "-p", project, "--env-file", str(credentials),
            "-f", str(HERE / "compose.yaml")]
    strict = base + ["--env-file", str(identity), "-f", str(HERE / "compose.identity.yaml")]
    migrations = local["migrations"]()
    before = [item for item in migrations if item.name < MIGRATION]
    after = [item for item in migrations if item.name >= MIGRATION]

    def apply(files):
        for migration in files:
            local["sql"](credentials, project, migration.read_text())

    try:
        subprocess.run(base + ["up", "-d", "--build", "--wait", "db", "storage", "auth"], check=True)
        apply(before)
        subprocess.run(
            [sys.executable, "-B", str(HERE / "apply-sat05-acl.py"), "--project", project], check=True
        )
        local["sql"](credentials, project, f"alter role gg_identity login password '{db_password}';")
        subprocess.run(strict + ["up", "-d", "--build", "--wait", "kong"], check=True)
        local["sql"](credentials, project, "update private.identity_settings set enabled=true;")
        verify(project, lambda: apply(after))
    except SystemExit:
        raise
    except Exception as exc:  # noqa: BLE001 - não expor corpos ou credenciais no log
        frames = traceback.extract_tb(exc.__traceback__)
        status = (
            exc.response.status_code
            if isinstance(exc, httpx.HTTPStatusError)
            else getattr(exc, "sqlstate", None)
        )
        raise SystemExit(
            f"SAT-M01 {type(exc).__name__} {status} em "
            f"{[(Path(frame.filename).name, frame.lineno) for frame in frames]}"
        ) from None
    finally:
        subprocess.run(strict + ["down", "-v", "--remove-orphans"], check=False)
        credentials.unlink(missing_ok=True)
        identity.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
