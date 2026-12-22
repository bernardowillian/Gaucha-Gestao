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

import httpx
import psycopg
from sat05_runtime_proof import account, denied, docker, expect, http, sql

ROOT = Path(__file__).resolve().parents[2] / "apps/satisfaction"
sys.path.extend([str(ROOT), str(ROOT / "tests")])


def verify_history(project, manager_token):
    if (
        os.getenv("GITHUB_ACTIONS") != "true"
        or os.getenv("CI") != "true"
        or not re.fullmatch(r"gg-identity-ci-\d+-\d+", project)
        or project != os.environ["GG_IDENTITY_CI_PROJECT"]
    ):
        raise SystemExit("SAT-07 exige CI descartável.")
    from sat07 import Importer, build_plan, checked_package, local_storage, sha
    from test_sat07_transfer import package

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
    token = json.loads(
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
        groups = defaultdict(list)
        for obj in rpc(state, args)["objects"]:
            groups[obj["bucket"]].append(obj["name"])
        assert "satisfaction-history" in groups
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
        assert rpc(state, args)["pending_files"] == 0
        # A ausência no catálogo não substitui a prova no backend de arquivos.
        for _ in range(30):
            remaining = docker(
                project,
                "storage",
                [
                    "node",
                    "-e",
                    """
const fs=require("node:fs");
const groups=JSON.parse(fs.readFileSync(0));
let count=0;
for(const [bucket,names] of Object.entries(groups)) for(const key of names){
 const path="/mnt/stub/stub/"+bucket+"/"+key;
 if(fs.existsSync(path)) count+=fs.readdirSync(path).length;
}
process.stdout.write(String(count));""",
                ],
                json.dumps(groups).encode(),
            )
            if remaining == b"0":
                break
            time.sleep(0.5)
        assert remaining == b"0"
        rpc(finish, args, 204)
        assert rpc(state, args)["completed"]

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
            importer = Importer(db, client, local_storage(), unit)
            for v in (1, 2):
                data = package(v).getvalue()
                preview = importer.execute(io.BytesIO(data))
                confirm = preview["confirmation"]
                sql(
                    project,
                    f"update core.user_role_assignments set active=false where user_id='{actor}'",
                )
                reject_ticket(token)
                sql(
                    project,
                    f"update core.user_role_assignments set active=true where user_id='{actor}'",
                )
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

            print(
                "PASS SAT-07 v1/v2: autorização, prévia, concorrência, conflito, interrupção, retomada, hashes, recibo, inventários de lote/PDF, exclusão física e zero OMR."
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
