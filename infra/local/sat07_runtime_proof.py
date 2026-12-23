"""Prova sintética SAT-07 dentro do Compose descartável da CI."""

import io
import json
import os
import re
import secrets
import sys
import time
import traceback
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier
from uuid import uuid4
from zipfile import ZipFile

import httpx
import psycopg
from sat05_runtime_proof import account, denied, docker, expect, http, sql

ROOT = Path(__file__).resolve().parents[2] / "apps/satisfaction"
sys.path.extend([str(ROOT), str(ROOT / "tests")])


def physical_files(project, groups):
    """Conta, por chave, as versões presentes no backend de arquivos do Storage."""
    return json.loads(
        docker(
            project,
            "storage",
            [
                "node",
                "-e",
                """
const fs=require("node:fs");
const groups=JSON.parse(fs.readFileSync(0));
const count={};
for(const [bucket,names] of Object.entries(groups)) for(const key of names){
 const path="/mnt/stub/stub/"+bucket+"/"+key;
 count[bucket+"/"+key]=fs.existsSync(path)?fs.readdirSync(path).length:0;
}
process.stdout.write(JSON.stringify(count));""",
            ],
            json.dumps(groups).encode(),
        )
    )


def verify_no_direct_access(project, db):
    """O login SQL do terminal só alcança satisfaction_history.run."""
    role = "satisfaction_history_login"
    reachable = sql(
        project,
        f"""select n.nspname||'.'||c.relname from pg_class c
      join pg_namespace n on n.oid=c.relnamespace
      where c.relkind in ('r','p','v','m','f')
        and n.nspname not in ('pg_catalog','information_schema')
        and has_schema_privilege('{role}',n.oid,'USAGE')
        and (has_table_privilege('{role}',c.oid,'SELECT,INSERT,UPDATE,DELETE')
          or has_any_column_privilege('{role}',c.oid,'SELECT,INSERT,UPDATE'))""",
    )
    if reachable:
        raise SystemExit(f"SAT-07: acesso SQL direto em {reachable.split()}")
    tables = {
        "satisfaction_history.tickets": "proof",
        "satisfaction_history.previews": "nonce",
        "satisfaction_history.transfers": "id",
        "satisfaction_history.assets": "id",
        "satisfaction_history.debits": "id",
        "satisfaction_history.records": "id",
        "satisfaction.researches": "id",
        "storage.objects": "id",
    }
    for table, column in tables.items():
        for statement in (
            f"select {column} from {table} limit 1",
            f"insert into {table} default values",
            f"update {table} set {column}={column}",
            f"delete from {table}",
        ):
            try:
                db.execute(statement)
            except psycopg.errors.InsufficientPrivilege:
                continue
            raise AssertionError("Acesso SQL direto: " + statement)


def verify_history(project, manager_token):
    if (
        os.getenv("GITHUB_ACTIONS") != "true"
        or os.getenv("CI") != "true"
        or not re.fullmatch(r"gg-identity-ci-\d+-\d+", project)
        or project != os.environ["GG_IDENTITY_CI_PROJECT"]
    ):
        raise SystemExit("SAT-07 exige CI descartável.")
    from sat07 import Importer, build_plan, checked_package, local_storage, sha
    from satisfaction_domain.transfer_records import canonical
    from test_sat07_transfer import evidences, package

    unit, actor = str(uuid4()), str(uuid4())
    email, password, secret = (
        f"sat07-{actor}@example.test",
        secrets.token_hex(20),
        secrets.token_hex(32),
    )
    account(project, actor, email, password)
    sql(
        project,
        f"""begin;
      insert into core.units(id,code,name) values ('{unit}','SAT07-RUNTIME','Unidade sintética');
      insert into private.identity_credentials(user_id,state) values ('{actor}','active');
      insert into core.user_role_assignments(user_id,role_id,scope_type)
        select '{actor}',id,'global' from core.roles where key='platform_administrator';
      alter role satisfaction_history_login login password '{secret}';
      commit;""",
    )
    def login():
        return json.loads(
            expect(
                http(
                    "/auth/v1/token?grant_type=password",
                    method="POST",
                    payload={"email": email, "password": password},
                ),
                200,
                "login SAT-07",
            )
        )["access_token"]

    token = login()

    def role(active):
        sql(
            project,
            f"update core.user_role_assignments set active={active} where user_id='{actor}'",
        )

    def reject_ticket(jwt):
        denied(
            http(
                "/rest/v1/rpc/sat07_ticket",
                method="POST",
                token=jwt,
                payload={"p_unit": unit, "p_digest": "a" * 64},
            ),
            "autorização SAT-07",
        )

    reject_ticket(manager_token)
    reject_ticket(None)

    def rpc(name, params, status=200):
        return json.loads(
            expect(
                http(
                    "/rest/v1/rpc/sat06_" + name,
                    method="POST",
                    token=token,
                    payload=params,
                ),
                status,
                name,
            )
            or b"null"
        )

    def remove(research, kind=None, target=None):
        args = {"p_research": research}
        if kind:
            args.update(p_kind=kind, p_target=target)
        preview, begin, state, finish, phrase = (
            (
                "import_preview",
                "begin_import_delete",
                "import_state",
                "finish_import_delete",
                "excluir lote" if kind == "batch" else "excluir pdf",
            )
            if kind
            else (
                "delete_preview",
                "begin_delete",
                "delete_state",
                "finish_delete",
                "excluir pesquisa",
            )
        )
        version = rpc(preview, args)["preview_version"]
        rpc(begin, {**args, "p_version": version, "p_phrase": phrase}, 204)

        def pending():
            current = rpc(state, args)
            groups = defaultdict(list)
            for obj in current["objects"]:
                groups[obj["bucket"]].append(obj["name"])
            return current["pending_files"], groups

        def delete(groups):
            for bucket, keys in groups.items():
                expect(
                    http(
                        "/storage/v1/object/" + bucket,
                        method="DELETE",
                        token=token,
                        payload={"prefixes": keys},
                    ),
                    200,
                    "exclusão histórica",
                )

        def wait_absent(groups):
            # A ausência no catálogo não substitui a prova no backend de arquivos.
            for _ in range(30):
                if not any(physical_files(project, groups).values()):
                    return
                time.sleep(0.5)
            raise AssertionError("Arquivo físico remanescente")

        total, groups = pending()
        history = groups["satisfaction-history"]
        assert len(history) > 1 and total == sum(map(len, groups.values()))
        # Controle positivo: o caminho conferido após a exclusão contém cada arquivo.
        before = physical_files(project, groups)
        assert len(before) == total and all(before.values())
        # Interrompe depois de um único JPEG. Nada pode ser dado como concluído.
        first = {"satisfaction-history": history[:1]}
        delete(first)
        wait_absent(first)
        rpc(finish, args, 409)
        remaining, resumed = pending()
        assert remaining == total - 1 and not rpc(state, args)["completed"]
        assert set(resumed["satisfaction-history"]) == set(history[1:])
        assert all(physical_files(project, resumed).values())
        # Retoma somente pelo inventário que o servidor ainda informa.
        delete(resumed)
        assert pending()[0] == 0
        wait_absent(groups)
        rpc(finish, args, 204)
        assert rpc(state, args)["completed"]

    def fresh(name, change=None, transcribed=1):
        """Pacote sintético de origem, nome e PDF próprios."""

        def distinct(rows):
            rows["survey_campaigns"][0].update(
                name=name, name_key=name.casefold(), closed_at=None
            )
            if change:
                change(rows)

        def origin(manifest, _files):
            manifest["provenance"]["origin"]["installation"] = uuid4().hex
            manifest["summary"].update(transcribed=transcribed)

        return package(
            2, change=distinct, alter=origin, suffix=b"\n%" + uuid4().hex.encode() + b"\n%%EOF\n"
        ).getvalue()

    def prepared(importer, data):
        rid, plan, content = build_plan(*checked_package(io.BytesIO(data)), unit)
        confirm = importer.execute(io.BytesIO(data))["confirmation"]
        scope = dict(id=rid, package=sha(data))
        return dict(**scope, plan=plan, confirmation=confirm), scope, content

    def conflict(call):
        try:
            call()
        except psycopg.Error as error:
            assert error.sqlstate == "PT409"
            return
        raise AssertionError("Conflito aceito")

    def count(table, rid):
        column = "id" if table == "transfers" else "transfer"
        return sql(
            project,
            f"select count(*) from satisfaction_history.{table} where {column}='{rid}'",
        )

    def competing_names(db, other, client, importer):
        """Duas origens disputam o mesmo nome. Só uma reserva, sem sobra da outra."""
        name = "Histórica sintética disputa"
        requests = [prepared(importer, fresh(name))[0] for _ in range(2)]
        barrier = Barrier(2)

        def reserve(pair):
            conn, request = pair
            barrier.wait(timeout=5)
            try:
                Importer(conn, client, importer.storage, unit).call("reserve", **request)
            except psycopg.Error as error:
                return error.sqlstate
            return "reserved"

        with ThreadPoolExecutor(max_workers=2) as pool:
            outcomes = list(pool.map(reserve, zip((db, other), requests, strict=True)))
        assert sorted(outcomes) == ["PT409", "reserved"]
        winner = requests[outcomes.index("reserved")]
        loser = requests[outcomes.index("PT409")]
        assert count("transfers", loser["id"]) == "0" and count("assets", loser["id"]) == "0"
        for asset in loser["plan"]["assets"]:
            key = {asset["bucket"]: [asset["name"]]}
            assert not any(physical_files(project, key).values())
        conflict(lambda: importer.call("preview", **loser))
        assert importer.call("reserve", **winner) == {"reserved": True}
        # Plano diferente para a mesma reserva é recusado e a reserva permanece.
        row = f"select plan_hash||name_key from satisfaction_history.transfers where id='{winner['id']}'"
        before = sql(project, row)
        changed = {**winner, "plan": {**winner["plan"], "published": []}}
        try:
            importer.call("reserve", **changed)
        except psycopg.errors.RaiseException as error:
            assert "Prévia divergente" in str(error)
        else:
            raise AssertionError("Plano divergente retomado")
        assert sql(project, row) == before

        # Reserva anterior à SAT-09: sem nome, bloqueia novas reservas na unidade.
        sql(
            project,
            f"update satisfaction_history.transfers set name_key=null where id='{winner['id']}'",
        )
        conflict(lambda: prepared(importer, fresh("Histórica sintética outro nome")))
        assert importer.call("reserve", **winner) == {"reserved": True}
        conflict(lambda: importer.call("preview", **loser))
        prepared(importer, fresh("Histórica sintética outro nome"))

    def tampered_comments(importer):
        """Plano divergente das revisões originais não publica coisa alguma."""

        def last(revisions):
            revisions[-1]["body"] = "Outro"

        def middle_body(revisions):
            revisions[0]["body"] = "Outro"

        def middle_state(revisions):
            revisions[1]["state"] = "removed"

        def middle_time(revisions):
            revisions[1]["decided_at"] = "2026-01-01T00:00:00"

        def middle_omitted(revisions):
            del revisions[1]
            revisions[1]["version"] = 2

        for tamper in (last, middle_body, middle_state, middle_time, middle_omitted):
            data = fresh("Histórica sintética " + tamper.__name__, evidences)
            request, scope, content = prepared(importer, data)
            plan = request["plan"]
            assert len(plan["comment_revisions"]) == 3
            tamper(plan["comment_revisions"])
            request["confirmation"] = importer.call(
                "preview", **{**request, "confirmation": None}
            )["confirmation"]
            importer.call("reserve", **request)
            with ZipFile(io.BytesIO(data)) as archive:
                for asset in plan["assets"]:
                    importer.transfer(archive, asset, content[asset["id"]], scope)
            try:
                importer.call("publish", **request)
            except psycopg.errors.RaiseException as error:
                assert "reconciliação" in str(error), tamper.__name__
            else:
                raise AssertionError("Publicação divergente: " + tamper.__name__)
            rid = scope["id"]
            assert (
                sql(
                    project,
                    f"""select (select count(*) from satisfaction.researches where id='{rid}')
                  +(select count(*) from satisfaction.comment_revisions where research_id='{rid}')
                  +(select count(*) from satisfaction_history.records where research_id='{rid}')
                  +(select count(*) from core.system_audit_log where entity_id='{rid}')
                  +(select count(*) from satisfaction_history.transfers where id='{rid}'
                      and (published_at is not null or receipt is not null))""",
                )
                == "0"
            ), tamper.__name__

    def legitimate_comments(importer):
        """pending e removed são publicados. Sem revisões, vale o registro corrente."""

        def dismissed(state):
            def change(rows):
                rows["survey_comments"][0].update(state="dismissed", text=None)
                rows["comment_revisions"].append(
                    dict(id=2, survey_id=2, at="2026-01-03T12:00:00", state=state)
                    | dict(text=None, classification=None)
                )

            return change

        def without_revisions(rows):
            rows["comment_revisions"].clear()

        for name, change, transcribed, expected in (
            ("pending", dismissed("pending"), 0, "1:transcribed,2:pending"),
            ("removed", dismissed("removed"), 0, "1:transcribed,2:removed"),
            ("sem revisões", without_revisions, 1, "1:transcribed"),
            ("sequência", evidences, 1, "1:transcribed,2:pending,3:transcribed"),
        ):
            data = fresh("Histórica sintética " + name, change, transcribed)
            confirm = importer.execute(io.BytesIO(data))["confirmation"]
            receipt = importer.execute(io.BytesIO(data), confirm)["receipt"]
            assert (
                sql(
                    project,
                    f"""select string_agg(version||':'||state,',' order by version)
                  from satisfaction.comment_revisions where research_id='{receipt["research"]}'""",
                )
                == expected
            ), name

        # Última publicação: dois recortes na página e datas conhecidas da tentativa.
        items = rpc(
            "evidence",
            {
                "p_research": receipt["research"],
                "p_document": receipt["map"]["source_documents"]["[1]"],
                "p_page": 1,
            },
        )
        at = "2026-01-02T12:00:00+00:00"
        dates = {x["kind"]: x["recorded_at"] for x in items}
        assert len(dates) == len(items) and dates == {
            "answer": None,
            "comment": None,
            "page_comment": None,
            "attempt": at,
            "archive": at,
        }

    def revoked_authority(db, client, importer):
        """Prova e débito emitidos antes perdem efeito com revogação e logout."""

        def distinct(rows):
            name = "Histórica sintética autoridade"
            rows["survey_campaigns"][0].update(
                name=name, name_key=name.casefold(), closed_at=None
            )

        def origin(manifest, _files):
            manifest["provenance"]["origin"]["installation"] = uuid4().hex

        data = package(2, change=distinct, alter=origin).getvalue()
        confirm = importer.execute(io.BytesIO(data))["confirmation"]
        rid, plan, content = build_plan(*checked_package(io.BytesIO(data)), unit)
        scope = dict(id=rid, package=sha(data))
        importer.call("reserve", **scope, plan=plan, confirmation=confirm)

        def issue(conn, asset):
            debit = conn.call("debit", asset=asset["id"], **scope)
            assert debit["method"] == "POST"

        def ticket(conn, asset):
            body = canonical(dict(op="debit", asset=asset["id"], **scope))
            response = conn.http.post(
                "http://127.0.0.1:54321/rest/v1/rpc/sat07_ticket",
                json={"p_unit": unit, "p_digest": sha(body)},
            )
            return response.raise_for_status().json(), body.decode()

        def run(proof):
            return db.execute(
                "select satisfaction_history.run(%s,%s)", proof
            ).fetchone()[0]

        def refused(proof):
            try:
                run(proof)
            except psycopg.errors.InsufficientPrivilege:
                return
            raise AssertionError("Prova aceita sem autoridade")

        def upload(conn, asset):
            source = content[asset["id"]]
            if isinstance(source, str):
                with ZipFile(io.BytesIO(data)) as archive:
                    source = archive.read(source)
            return conn.http.post(
                conn.storage + asset["bucket"] + "/" + asset["name"],
                content=source,
                headers={
                    "Content-Type": "application/pdf"
                    if asset["kind"] == "pdf"
                    else "image/jpeg",
                    "x-upsert": "false",
                },
            )

        def not_stored(conn, asset):
            assert 400 <= upload(conn, asset).status_code < 500
            assert (
                sql(
                    project,
                    f"select count(*) from storage.objects where bucket_id='{asset['bucket']}' and name='{asset['name']}'",
                )
                == "0"
            )
            key = {asset["bucket"]: [asset["name"]]}
            assert not any(physical_files(project, key).values())

        first, second, third, fourth = plan["assets"][:4]
        issue(importer, first)
        proof = ticket(importer, second)
        role(False)
        try:
            refused(proof)
            not_stored(importer, first)
        finally:
            role(True)
        # Controles positivos: a mesma prova e o mesmo débito valem com o papel.
        assert run(proof)["method"] == "POST"
        upload(importer, first).raise_for_status()

        session = login()
        with httpx.Client(
            headers={
                "Authorization": "Bearer " + session,
                "Accept-Encoding": "identity",
            },
            trust_env=False,
            timeout=30,
        ) as other_client:
            other = Importer(db, other_client, importer.storage, unit)
            issue(other, third)
            proof = ticket(other, fourth)
            expect(
                http("/auth/v1/logout?scope=local", method="POST", token=session),
                204,
                "logout SAT-07",
            )
            refused(proof)
            not_stored(other, third)

    try:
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
                headers={
                    "Authorization": "Bearer " + token,
                    "Accept-Encoding": "identity",
                },
                trust_env=False,
                timeout=30,
            ) as client,
        ):
            verify_no_direct_access(project, db)
            importer = Importer(db, client, local_storage(), unit)
            for v in (1, 2):
                data = package(v).getvalue()
                preview = importer.execute(io.BytesIO(data))
                confirm = preview["confirmation"]
                role(False)
                reject_ticket(token)
                role(True)
                try:
                    importer.execute(io.BytesIO(data), str(uuid4()))
                    raise AssertionError("Prévia forjada")
                except psycopg.Error:
                    pass
                # Duas conexões independentes disputam o mesmo escopo e a mesma prévia.
                rid, plan, _ = build_plan(*checked_package(io.BytesIO(data)), unit)
                scope = {
                    "id": rid,
                    "package": sha(data),
                    "plan": plan,
                    "confirmation": confirm,
                }
                with (
                    psycopg.connect(
                        host="127.0.0.1",
                        port=54322,
                        dbname="postgres",
                        user="satisfaction_history_login",
                        password=secret,
                        autocommit=True,
                    ) as other,
                    ThreadPoolExecutor(max_workers=2) as pool,
                ):
                    barrier = Barrier(2)

                    def reserve(conn, barrier=barrier, scope=scope):
                        barrier.wait(timeout=5)
                        return Importer(conn, client, importer.storage, unit).call(
                            "reserve", **scope
                        )

                    assert (
                        list(pool.map(reserve, [db, other])) == [{"reserved": True}] * 2
                    )
                assert (
                    sql(
                        project,
                        f"select count(*) from satisfaction_history.transfers where id='{rid}' and published_at is null",
                    )
                    == "1"
                )
                assert (
                    sql(
                        project,
                        f"select count(*) from satisfaction.researches where id='{rid}'",
                    )
                    == "0"
                )
                try:
                    importer.call("preview", **{**scope, "package": "0" * 64})
                    raise AssertionError("Origem divergente aceita")
                except psycopg.Error as error:
                    assert error.sqlstate == "PT409"
                original = importer.transfer

                def interrupt(*args, original=original):
                    original(*args)
                    raise InterruptedError

                importer.transfer = interrupt
                try:
                    importer.execute(io.BytesIO(data), confirm)
                    raise AssertionError("Sem interrupção")
                except InterruptedError:
                    pass
                importer.transfer = original
                receipt = importer.execute(io.BytesIO(data), confirm)["receipt"]
                assert receipt["report"] == preview["report"]
                assert importer.execute(io.BytesIO(data))["receipt"] == receipt
                rid = receipt["research"]
                assert (
                    sql(
                        project,
                        f"""select (select count(*) from satisfaction.answers where research_id='{rid}')={8 * (v + 1)}
                  and not exists(select from satisfaction_control.jobs where research_id='{rid}')
                  and not exists(select from satisfaction.forms where research_id='{rid}' and created_by is not null)
                  and (select count(*) from satisfaction_history.records where research_id='{rid}')={sum(preview["report"]["counts"].values())}""",
                    )
                    == "t"
                )
                # PDF sem registro de página: visível só no escopo, sem criar página.
                listed = [
                    json.loads(
                        expect(
                            http(
                                "/rest/v1/rpc/sat07_documents",
                                method="POST",
                                token=jwt,
                                payload={"p_research": rid},
                            ),
                            200,
                            "documentos sem página",
                        )
                    )
                    for jwt in (token, manager_token)
                ]
                assert len(listed[0]) == (1 if v == 1 else 0) and listed[1] == []
                denied(
                    http(
                        "/rest/v1/rpc/sat07_documents",
                        method="POST",
                        payload={"p_research": rid},
                    ),
                    "documentos anônimo",
                )
                if v == 2:
                    doc = receipt["map"]["source_documents"]["[1]"]
                    for kind, target in (
                        ("batch", receipt["map"]["import_batches"]["[1]"]),
                        ("document", doc),
                    ):
                        counts = rpc(
                            "import_preview",
                            {"p_research": rid, "p_kind": kind, "p_target": target},
                        )["counts"]
                        assert counts["files"] == 5 and counts["evidence"] == 4
                    assert (
                        sql(
                            project,
                            f"select count(*) from satisfaction.page_decisions where document_id='{doc}' and actor_id is null",
                        )
                        == "1"
                    )
                    items = rpc(
                        "evidence", {"p_research": rid, "p_document": doc, "p_page": 1}
                    )
                    second = rpc(
                        "evidence", {"p_research": rid, "p_document": doc, "p_page": 2}
                    )
                    dates = {x["kind"]: x["recorded_at"] for x in items}
                    assert dates == {
                        "answer": None,
                        "comment": None,
                        "archive": "2026-01-02T12:00:00+00:00",
                    }
                    assert [(x["kind"], x["recorded_at"]) for x in second] == [
                        ("page_comment", None)
                    ]
                    key = items[0]["object_key"]
                    url = "/storage/v1/object/authenticated/satisfaction-history/" + key
                    denied(http(url, token=manager_token), "JPEG fora do escopo")
                    assert expect(
                        http(url, token=token), 200, "JPEG privado"
                    ).startswith(b"\xff\xd8")
                    denied(
                        http(
                            url.replace("authenticated/", ""),
                            method="POST",
                            token=token,
                            payload=b"x",
                        ),
                        "sobrescrita",
                    )
                    for asset in plan["assets"]:
                        target = (
                            importer.storage + asset["bucket"] + "/" + asset["name"]
                        )
                        response = client.post(
                            target,
                            content=b"x",
                            headers={
                                "x-upsert": "true",
                                "Content-Type": "image/jpeg"
                                if asset["kind"] != "pdf"
                                else "application/pdf",
                            },
                        )
                        assert 400 <= response.status_code < 500
                        importer.read(asset["bucket"] + "/" + asset["name"], asset)
                    remove(rid)
                    for kind, table in (
                        ("document", "source_documents"),
                        ("batch", "import_batches"),
                    ):

                        def distinct(rows, kind=kind):
                            name = "Histórica sintética " + kind
                            rows["survey_campaigns"][0].update(
                                name=name, name_key=name.casefold(), closed_at=None
                            )

                        def origin(manifest, _files):
                            manifest["provenance"]["origin"]["installation"] = (
                                uuid4().hex
                            )

                        extra = package(2, change=distinct, alter=origin).getvalue()
                        ticket = importer.execute(io.BytesIO(extra))["confirmation"]
                        imported = importer.execute(io.BytesIO(extra), ticket)[
                            "receipt"
                        ]
                        remove(
                            imported["research"], kind, imported["map"][table]["[1]"]
                        )

            with psycopg.connect(
                host="127.0.0.1",
                port=54322,
                dbname="postgres",
                user="satisfaction_history_login",
                password=secret,
                autocommit=True,
            ) as other:
                competing_names(db, other, client, importer)
            tampered_comments(importer)
            legitimate_comments(importer)
            revoked_authority(db, client, importer)
            print(
                "PASS SAT-07 v1/v2: autorização, prévia, concorrência, conflito, interrupção, retomada, hashes, recibo, inventários de lote/PDF, exclusão física interrompida e retomada, login sem acesso direto, revogação, logout e zero OMR."
            )
    except Exception as exc:  # noqa: BLE001 - não expor corpos ou credenciais no log
        frames = traceback.extract_tb(exc.__traceback__)
        status = (
            exc.response.status_code
            if isinstance(exc, httpx.HTTPStatusError)
            else getattr(exc, "sqlstate", None)
        )
        raise SystemExit(
            f"SAT-07 {type(exc).__name__} {status} em {[(Path(frame.filename).name, frame.lineno) for frame in frames]}"
        ) from None
    finally:
        sql(project, "alter role satisfaction_history_login nologin password null")
