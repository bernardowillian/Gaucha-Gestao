#!/usr/bin/env python3
"""Ensaio descartável da instalação persistente, com dados exclusivamente sintéticos.

Cria projeto, rede, porta, diretórios e segredos próprios e remove somente eles ao final.
Exige CI ou C30_REHEARSAL=descartavel. Nunca executar na C30.
"""
import hashlib
import importlib.util
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from http.client import HTTPConnection
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

import c30
import sat05_runtime_proof as proof

sys.path.insert(0, str(c30.ROOT / "scripts/ops/c30-backup"))
import backup  # noqa: E402

ORIGIN = "https://c30-ensaio.test"
FOREIGN = "https://invasor.example.test"
PREFIX = os.environ.get("C30_REHEARSAL_PREFIX", "172.31.247")


def check(condition, phase):
    if not condition:
        raise SystemExit("ENSAIO C30 FALHOU: " + phase)


def passed(message):
    print("PASS " + message, flush=True)


def refused(phase, action, *args):
    try:
        action(*args)
    except SystemExit as error:
        check(str(error).startswith("C30:") or str(error).startswith("Falha") or "Consumidor" in str(error),
              phase + " (motivo inesperado)")
        return
    raise SystemExit("ENSAIO C30 FALHOU: " + phase + " foi aceito.")


def free_port():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


class Client:
    def __init__(self, port, anon):
        self.port, self.anon = port, anon

    def call(self, method, path, *, token=None, body=None, headers=None):
        connection = HTTPConnection("127.0.0.1", self.port, timeout=60)
        headers = {**({"apikey": self.anon} if self.anon else {}), **(headers or {})}
        if token:
            headers["Authorization"] = "Bearer " + token
        if isinstance(body, dict):
            headers["Content-Type"] = "application/json"
            body = json.dumps(body).encode()
        try:
            connection.request(method, path, body=body, headers=headers)
            response = connection.getresponse()
            return response.status, response.read(), {k.lower(): v for k, v in response.getheaders()}
        finally:
            connection.close()

    def json(self, method, path, expected, phase, **options):
        status, body, _ = self.call(method, path, **options)
        check(status in expected, f"{phase}: HTTP {status}")
        return json.loads(body) if body else None

    def login(self, email, password):
        return self.json("POST", "/auth/v1/token?grant_type=password", (200,), "login",
                         body={"email": email, "password": password})["access_token"]

    def upload(self, token, research, pdf):
        body, content_type = proof.multipart([pdf])
        return self.call("POST", f"/api/satisfaction/v1/researches/{research}/uploads", token=token, body=body,
                         headers={"Content-Type": content_type, "If-Match": "1",
                                  "Idempotency-Key": str(uuid4())})


def states(values):
    ids = c30.docker("ps", "-a", "--filter", "label=com.docker.compose.project=" + values["C30_PROJECT"],
                     "--format", '{{.Label "com.docker.compose.service"}}={{.State}}').split()
    return dict(item.split("=") for item in ids)


def wait_job(values, document):
    for _ in range(180):
        state = c30.sql(values, f"select state from satisfaction_control.jobs where document_id='{document}'",
                        user="supabase_admin")
        if state == "complete":
            return
        check(state not in ("failed", "suspended", "cancelled"), "processamento do PDF: " + state)
        time.sleep(1)
    check(False, "processamento do PDF não terminou")


def process_pdf(values, client, token, research, pdf):
    status, body, _ = client.upload(token, research, pdf)
    check(status == 200, f"upload: HTTP {status}")
    item = json.loads(body)["files"][0]
    check(item["status"] == "confirmed", "upload sem confirmação")
    wait_job(values, item["document_id"])
    return item["document_id"]


def worker_probe(values, service, role, secret):
    """Conexão com senha válida a partir de origem errada deve ser recusada pelo HBA."""
    source = """
import sys, psycopg
role = sys.argv[1]
password = sys.stdin.read()
try:
    psycopg.connect(host='sat05-db', dbname='postgres', user=role, password=password, connect_timeout=3).close()
except psycopg.OperationalError as error:
    sys.exit(0 if 'pg_hba.conf rejects' in str(error) else 3)
sys.exit(2)
"""
    result = subprocess.run(["docker", "exec", "-i", f"{values['C30_PROJECT']}-{service}-1", "python", "-B",
                             "-c", source, role], input=secret, text=True, capture_output=True, timeout=30)
    check(result.returncode == 0, "HBA aceitou origem incorreta")


def rehearse(temporary):
    project = f"gaucha-c30-ensaio-{os.getpid()}"
    config, data, port = temporary / "config", temporary / "data", free_port()
    c30.STATE = temporary / "state"
    c30.init(config, ORIGIN, data, mount="", api_port=port, prefix=PREFIX, project=project)
    values = c30.settings(config)
    releases = [values["C30_RELEASE"]]  # Versões com imagens a remover ao final.
    try:
        refused("origem sem HTTPS", c30.parse_origin, "http://c30-ensaio.test")
        refused("origem curinga", c30.parse_origin, "https://*.example.test")
        refused("segunda inicialização", c30.init, config, ORIGIN, data)
        check(c30.preflight({**values, "C30_SAT_PREFIX": "172.17.0"}), "rede sobreposta não detectada")
        check(c30.preflight({**values, "C30_DATA_ROOT": str(temporary / "ausente")}),
              "dados ausentes não detectados")
        passed("guardas de origem, configuração, rede e diretório de dados.")

        c30.install(values)
        passed("banco novo, migrations, ACL privilegiada e base saudável.")
        refused("segunda instalação", c30.install, values)
        refused("ACL com instância divergente", c30.apply_privileged, {**values, "C30_INSTANCE_ID": "0" * 32})
        refused("banco de outra instância", c30.migrate, {**values, "C30_INSTANCE_ID": "0" * 32})
        for script, args in (("infra/local/apply-sat05-acl.py", ["--project", project]),):
            result = subprocess.run([sys.executable, "-B", str(c30.ROOT / script), *args], capture_output=True)
            check(result.returncode != 0, "trava de DEV/CI aceitou o projeto persistente")
        c30.migrate(values)
        passed("repetição, instância divergente e travas de DEV/CI recusadas; migrate idempotente.")

        anon = values["ANON_KEY"]
        client = Client(port, anon)
        admin_email, admin_password = "admin@c30-ensaio.test", "Ensaio-" + uuid4().hex
        c30.admin(values, admin_email, "Administrador Ensaio", admin_password)
        refused("segundo administrador inicial", c30.admin, values, "b@c30-ensaio.test", "Outro", admin_password)
        admin_token = client.login(admin_email, admin_password)

        units = {"ENSAIO-1": str(uuid4()), "ENSAIO-2": str(uuid4())}
        c30.sql(values, "insert into core.units(id,code,name) values " + ",".join(
            f"('{unit}','{code}','Unidade sintética {code}')" for code, unit in units.items()))
        role = c30.sql(values, "select id from core.roles where key='satisfaction_manager'")
        people = {}
        for code, unit in units.items():
            email = f"gestor-{code.lower()}@c30-ensaio.test"
            created = client.json("POST", "/auth/v1/identity/users", (201,), "cadastro pelo Identity",
                                  token=admin_token, headers={"Origin": ORIGIN},
                                  body={"operation": str(uuid4()), "name": "Gestor sintético", "email": email,
                                        "roleId": role, "unitId": unit, "sectorId": None, "verified": True})
            temporary_password, password = created["temporaryPassword"], "Definitiva-" + uuid4().hex
            first = client.login(email, temporary_password)
            client.json("POST", "/auth/v1/identity/me/password", (200,), "troca da senha temporária",
                        token=first, headers={"Origin": ORIGIN},
                        body={"operation": str(uuid4()), "password": password, "confirmation": password,
                              "currentPassword": temporary_password})
            people[code] = client.login(email, password)
        manager = people["ENSAIO-1"]
        passed("Identity persistente: administrador, cadastro, senha temporária, troca e nova sessão.")

        status, _, _ = client.call("GET", "/auth/v1/identity/me", token=admin_token, headers={"Origin": FOREIGN})
        check(status == 403, "Identity aceitou origem estranha")
        status, _, headers = client.call("OPTIONS", "/rest/v1/units", headers={
            "Origin": FOREIGN, "Access-Control-Request-Method": "GET"})
        check(headers.get("access-control-allow-origin") not in ("*", FOREIGN), "CORS genérico")
        for method, path, options in (
                ("POST", "/auth/v1/signup", {"body": {"email": "x@c30-ensaio.test", "password": "x" * 20}}),
                ("GET", "/auth/v1/admin/users", {"token": values["SERVICE_ROLE_KEY"]}),
                ("GET", "/storage/v1/bucket", {}),
                ("GET", "/storage/v1/s3/", {})):
            status, _, _ = client.call(method, path, **options)
            check(status >= 400, f"rota indevida aceita: {path}")
        passed("origem estranha, CORS, cadastro público, administração do Auth e rotas brutas recusados.")

        c30.satisfaction(values)
        refused("segundo consumidor", c30.satisfaction, values)
        research = client.json("POST", "/rest/v1/rpc/sat04_save_research", (200,), "criação da pesquisa",
                               token=manager, body={"p_name": "Pesquisa sintética C30",
                                                    "p_competence": "2097-01-01", "p_unit": units["ENSAIO-1"]})
        pdf = proof.fixture_pdf(project)
        document = process_pdf(values, client, manager, research, pdf)
        status, body, _ = client.call("GET", "/storage/v1/object/authenticated/satisfaction-originals/"
                                      f"{document}.pdf", token=manager)
        check(status == 200 and body == pdf, "original divergente")
        check(int(c30.sql(values, "select count(*) from storage.objects where bucket_id='satisfaction-evidence'",
                          user="supabase_admin")) > 0, "evidências ausentes")
        passed("PDF sintético enviado, conferido byte a byte e processado pelo worker com evidências.")

        shared_units(values, client, admin_token, role, people["ENSAIO-2"], units["ENSAIO-2"], variant(variant(variant(pdf))))

        check(client.upload(None, research, pdf)[0] == 401, "upload sem sessão")
        check(client.upload(people["ENSAIO-2"], research, pdf)[0] in (401, 403, 404),
              "upload de outra unidade")
        for token in (None, people["ENSAIO-2"]):
            status, _, _ = client.call("GET", "/storage/v1/object/authenticated/satisfaction-originals/"
                                       f"{document}.pdf", token=token)
            check(status >= 400, "leitura indevida do original")
        status, body, _ = client.call("GET", "/rest/v1/profiles?select=id", headers={"Accept-Profile": "core"})
        check(status >= 400 or json.loads(body) == [], "anônimo leu perfis")
        secret = (config / "secrets/sat05_worker_password").read_text()
        worker_probe(values, "satisfaction-upload", c30.WORKER_ROLE, secret)
        published = c30.docker("ps", "--filter", "label=com.docker.compose.project=" + project,
                               "--format", "{{.Ports}}")
        check(re.findall(r"([0-9a-f.:\[\]]+):\d+->", published) == ["127.0.0.1"], "porta publicada a mais")
        limits = c30.docker("inspect", "-f", "{{.HostConfig.NanoCpus}} {{.HostConfig.Memory}} "
                            "{{.HostConfig.ReadonlyRootfs}} {{.HostConfig.RestartPolicy.Name}}",
                            f"{project}-satisfaction-worker-1")
        check(limits == f"2000000000 {1024 ** 3} true no", "limites do worker: " + limits)
        passed("negativas de sessão, unidade, anônimo e HBA; loopback único; worker com 2 CPUs e 1 GiB.")

        verify_anonymous_surface(values, Client(port, None))
        passed("sem apikey: nada é lido; anônimo sem relações, tabelas com RLS e só duas funções inertes.")

        verify_admin_recovery(values, client, admin_email, admin_password)
        passed("recuperação do administrador: quarentena, sessões encerradas, repetição, negativas e auditoria.")

        verify_backup_profile(values, data)
        passed("perfil de backup reconhece a composição; parada ordenada limpa e banco sem escritores.")

        # Queda de energia simulada: tudo parado, sem recriação. A política é restart=no.
        c30.compose(values, "stop")
        (c30.STATE / "thaw.json").write_text("{}")
        c30.reconcile(values)
        check(set(states(values).values()) == {"exited"}, "retomada ignorou o journal de backup")
        (c30.STATE / "thaw.json").unlink()
        (data / "storage").rename(data / "storage.ausente")
        refused("dados ausentes na partida", c30.reconcile, values)
        (data / "storage.ausente").rename(data / "storage")
        c30.reconcile(values)
        check(set(states(values).values()) == {"running"}, "serviços não retomados")
        second = process_pdf(values, client, manager, research, variant(pdf))
        check(second != document, "segundo documento ausente")
        passed("partida após parada total: dados preservados, worker vinculado de novo e PDF processado.")

        c30.docker("restart", "-t", "5", f"{project}-satisfaction-transfer-1")
        c30.reconcile(values)
        process_pdf(values, client, manager, research, variant(variant(pdf)))
        passed("reinício do ingresso de transferência: canal técnico reconstruído.")

        verify_updates(values, temporary, client, manager, research, pdf, releases)

        record = json.loads((config / "workers.json").read_text())[0]
        generation = c30.sql(values, f"""select generation from satisfaction_control.consumers
            where user_id='{record['user']}'""", user="supabase_admin")
        c30.sql(values, f"select satisfaction_control.disable_consumer('{record['user']}',{generation})",
                user="supabase_admin")
        refused("retomada de consumidor revogado", c30.reconcile, values)
        check(c30.sql(values, "select rolcanlogin from pg_roles where rolname='" + c30.WORKER_ROLE + "'") == "f",
              "revogação desfeita")
        passed("revogação externa preservada pela retomada automática.")
    finally:
        subprocess.run([*c30.compose_command(values), "down", "-v", "--remove-orphans"], check=False,
                       capture_output=True)
        built = [f"gaucha-c30/{name}:{release}" for release in releases
                 for name in ("identity", "kong", "satisfaction")]
        built += [f"gaucha-c30/db:{release}" for release in releases[1:]]
        image = f"gaucha-c30/db:{releases[0]}"
        subprocess.run(["docker", "run", "--rm", "--network", "none", "--entrypoint", "rm", "-v",
                        f"{temporary}:/x", image, "-rf", "/x/data", "/x/config"], check=False,
                       capture_output=True)
        subprocess.run(["docker", "image", "rm", *built, image], check=False, capture_output=True)


def new_release(app, source, changes, releases):
    """Commit sintético em clone próprio, tratado como o próximo estado integrado da main."""
    def git(*args, root):
        return c30.run(["git", "-c", f"safe.directory={root}", "-c", "user.name=Ensaio",
                        "-c", "user.email=ensaio@c30-ensaio.test", "-C", str(root), *args])

    previous = os.umask(0o022)
    try:
        clone = app / "releases/preparo"
        c30.run(["git", "-c", f"safe.directory={source}", "clone", "-q", "--no-hardlinks", str(source),
                 str(clone)])
        for name, change in changes.items():
            path = clone / name
            path.write_text(change(path.read_text() if path.exists() else ""))
        git("add", "-A", root=clone)
        git("commit", "-qm", "ensaio", root=clone)
        sha = git("rev-parse", "HEAD", root=clone)
        git("update-ref", "refs/remotes/origin/main", sha, root=clone)
        final = app / "releases" / sha
        clone.rename(final)
    finally:
        os.umask(previous)
    releases.append(sha)
    return final, sha


def load_update(checkout, state):
    """Carrega a ferramenta do checkout pretendido, como o operador a executa."""
    names = ("c30", "migration_guard", "sat05_notebook", "sat05_runtime_proof")
    saved = {name: sys.modules.pop(name) for name in names if name in sys.modules}
    path = list(sys.path)
    try:
        spec = importlib.util.spec_from_file_location("update_" + checkout.name, checkout / "infra/c30/update.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
    finally:
        for name in names:
            sys.modules.pop(name, None)
        sys.modules.update(saved)
        sys.path[:] = path
    module.c30.STATE = state
    module.MINIMUM_FREE = 1024 ** 3  # O runner descartável tem menos folga que a C30.
    return module


def containers(values):
    lines = c30.docker("ps", "-a", "--filter", "label=com.docker.compose.project=" + values["C30_PROJECT"],
                       "--format", '{{.Label "com.docker.compose.service"}}={{.ID}}').split()
    return dict(line.split("=") for line in lines)


def snapshot(values):
    """Impressão do que uma atualização não pode mudar: registros, objetos, identidades e configuração."""
    # Colunas omitidas mudam a cada login do consumidor técnico, que a retomada refaz.
    tables = {"auth.users": "id, email, encrypted_password, raw_app_meta_data, raw_user_meta_data",
              "auth.identities": "id, user_id, provider, provider_id", "core.profiles": "*",
              "core.user_role_assignments": "*", "core.system_audit_log": "*", "satisfaction.researches": "*",
              "satisfaction.batches": "*", "satisfaction_control.files": "*", "satisfaction_control.evidence": "*",
              "storage.buckets": "id, name, public", "storage.objects": "id, bucket_id, name, version, metadata"}
    result = {table: c30.sql(values, f"""select count(*) || ':' || md5(coalesce(string_agg(
        row_to_json(t)::text, '' order by row_to_json(t)::text), '')) from (select {columns} from {table}) t""",
                             user="supabase_admin") for table, columns in tables.items()}
    storage = Path(values["C30_DATA_ROOT"]) / "storage"
    result["bytes"] = {str(path.relative_to(storage)): hashlib.sha256(path.read_bytes()).hexdigest()
                       for path in sorted(storage.rglob("*")) if path.is_file()}
    config = Path(values["C30_CONFIG_DIR"])
    result["config"] = {key: value for key, value in c30.read_env(config).items() if key != "C30_RELEASE"}
    result["secrets"] = {name: (config / "secrets" / name).read_bytes() for name in c30.SECRETS}
    result["hba"] = (config / "pg_hba.conf").read_bytes()
    result["consumers"] = [(item["user"], item["email"], item["password"])
                           for item in json.loads((config / "workers.json").read_text())]
    check(result["bytes"] and result["consumers"], "snapshot sem objetos ou consumidor")
    return result


def verify_updates(values, temporary, client, manager, research, pdf, releases):
    app = temporary / "app"
    (app / "releases").mkdir(parents=True)
    app.chmod(0o755)
    initial = app / "web/releases/inicial"
    initial.mkdir(parents=True)
    (initial / "index.html").write_text("versão instalada")
    (app / "web/current").symlink_to(initial)
    (app / "current").symlink_to(c30.ROOT)
    original = c30.ROOT
    installed, before, ids = values["C30_RELEASE"], snapshot(values), containers(values)

    web_path, web_sha = new_release(app, original, {
        "apps/web/index.html": lambda text: text.replace("</head>", '<meta name="ensaio-c30"></head>')}, releases)
    web = load_update(web_path, c30.STATE)
    refused("SHA que não é o do checkout", web.apply, values, "0" * 40, [], app)
    refused("banco de outra instância", web.apply, {**values, "C30_INSTANCE_ID": "0" * 32}, web_sha, [], app)
    (web_path / "package.json").write_text((web_path / "package.json").read_text() + "\n")
    refused("checkout alterado", web.apply, values, web_sha, [], app)
    c30.run(["git", "-c", f"safe.directory={web_path}", "-C", str(web_path), "checkout", "-q", "package.json"])
    web.apply(values, web_sha, [], app)
    check((app / "web/current").resolve().name == web_sha
          and "ensaio-c30" in (app / "web/current/index.html").read_text(), "frontend não publicado")
    check(containers(values) == ids and c30.settings(Path(values["C30_CONFIG_DIR"]))["C30_RELEASE"] == installed
          and (app / "current").resolve() == original.resolve(), "frontend alterou o backend")
    web.rollback(values, app)
    check((app / "web/current").resolve() == initial.resolve(), "retorno do frontend")
    web.apply(values, web_sha, [], app)
    passed("atualização exclusiva do frontend, recusas de destino e retorno sem tocar no backend.")

    migration = "20990101000000_ensaio_c30.sql"
    comment = {"apps/core-identity/server.mjs": lambda text: text + "\n// ensaio C30\n",
               "apps/satisfaction/sat05_worker.py": lambda text: text + "\n# ensaio C30\n",
               f"supabase/migrations/{migration}": lambda text: (
                   "begin;\ncreate table private.ensaio_c30 (id int primary key);\n"
                   "alter table private.ensaio_c30 enable row level security;\ncommit;\n")}
    back_path, back_sha = new_release(app, web_path, comment, releases)
    back = load_update(back_path, c30.STATE)
    refused("migration sem autorização", back.apply, values, back_sha, [], app)
    real_up = back.c30.up

    def broken(values_, *services, **options):
        if "--force-recreate" in options.get("extra", ()):
            back.c30.refuse("falha sintética na recriação.")
        real_up(values_, *services, **options)

    with patch.object(back.c30, "up", broken):
        refused("falha durante a atualização", back.apply, values, back_sha, [migration], app)
    check((c30.STATE / c30.UPDATE_JOURNAL).exists(), "falha parcial sem registro")
    refused("retomada automática durante atualização pendente", back.c30.reconcile, values)
    back.c30.compose(values, "stop")  # Reinício do host com a atualização pendente.
    back.rollback(values, app)
    check(values["C30_RELEASE"] == installed and not (c30.STATE / c30.UPDATE_JOURNAL).exists()
          and (app / "current").resolve() == original.resolve() and not back.unhealthy(values),
          "retorno após falha")
    check(snapshot(values) == before, "retorno alterou registros")
    passed("falha parcial: estado identificável, retomada bloqueada e retorno com schema preservado.")

    ids = containers(values)
    back.apply(values, back_sha, [], app)  # A migration aditiva já está no ledger.
    after = containers(values)
    recreated = {name for name in after if after[name] != ids[name]}
    check(recreated == {"identity", *c30.SATISFACTION}, "serviços recriados: " + ", ".join(sorted(recreated)))
    check(values["C30_RELEASE"] == back_sha and (app / "current").resolve() == back_path.resolve(), "versão ativa")
    check(snapshot(values) == before, "atualização alterou registros")
    check(c30.sql(values, "select to_regclass('private.ensaio_c30') is not null") == "t", "migration ausente")
    process_pdf(values, client, manager, research, variant(variant(variant(variant(pdf)))))
    passed("atualização seletiva: só identity e Satisfação, dados preservados, consumidor retomado.")

    verify_migration_recovery(values, app, back_path, releases)
    verify_first_up_recovery(values, app, releases)

    ids, before = containers(values), snapshot(values)
    ledger = c30.sql(values, "select count(*) from supabase_migrations.schema_migrations")
    fix_path = (app / "current").resolve()
    fix_path = verify_destructive(values, app, fix_path, releases)
    ids, before = containers(values), snapshot(values)
    ledger = c30.sql(values, "select count(*) from supabase_migrations.schema_migrations")

    split = "20990103000000_ensaio_c30_dividida.sql"
    split_path, split_sha = new_release(app, fix_path, {f"supabase/migrations/{split}": lambda text: (
        "begin;\ncreate table private.ensaio_c30_meia (id int); commit; begin; select 1/0;\ncommit;\n")}, releases)
    tool = load_update(split_path, c30.STATE)
    refused("duas transações na mesma linha", tool.apply, values, split_sha, [split], app, [split])
    refused("duas transações pela aplicação direta", tool.c30.migrate, values)
    check(snapshot(values) == before and c30.sql(
        values, "select count(*) from supabase_migrations.schema_migrations") == ledger and c30.sql(
        values, "select to_regclass('private.ensaio_c30_meia') is null") == "t", "aplicação parcial")
    passed("migration com duas transações recusada antes de executar: banco e ledger intactos.")


def verify_destructive(values, app, source, releases):
    """Alto risco só sobre a tabela sintética do ensaio: recusas, falha sem commit e aplicação autorizada."""
    name = "20990102000000_ensaio_c30_destrutiva.sql"
    drop = "drop table private.ensaio_c30;\n"
    c30.sql(values, "insert into private.ensaio_c30 values (1), (2);", user="supabase_admin")

    def state():
        return (snapshot(values), c30.sql(values, "select count(*) from supabase_migrations.schema_migrations"),
                c30.sql(values, "select to_regclass('private.ensaio_c30') is not null"))

    def release(origin, body):
        return new_release(app, origin, {f"supabase/migrations/{name}": lambda text: f"begin;\n{body}commit;\n"},
                           releases)

    previous, before, ids = values["C30_RELEASE"], state(), containers(values)
    unreadable_path, unreadable_sha = release(source, drop + "select 1 \\gexec\n")
    tool = load_update(unreadable_path, c30.STATE)
    bound = [f"{name}@{unreadable_sha}"]
    refused("arquivo ilegível com todas as autorizações", tool.apply, values, unreadable_sha, [name], app, [name],
            bound, bound)

    failing_path, failing_sha = release(source, drop + "do $$ begin raise exception 'ensaio'; end $$;\n")
    failing = load_update(failing_path, c30.STATE)
    bound, other = [f"{name}@{failing_sha}"], [f"{name}@{unreadable_sha}"]
    for label, high, backup in (("sem autorização de alto risco", [], []), ("sem aceite da falta de backup", bound, []),
                                ("autorização de outro SHA", other, bound), ("aceite de outro SHA", bound, other)):
        refused(label, failing.apply, values, failing_sha, [name], app, [name], high, backup)
    check(not (c30.STATE / c30.UPDATE_JOURNAL).exists() and state() == before and containers(values) == ids,
          "recusa alterou o ambiente")
    refused("migration destrutiva que falha no banco", failing.apply, values, failing_sha, [name], app, [name],
            bound, bound)
    check((c30.STATE / c30.UPDATE_JOURNAL).exists() and state() == before, "falha deixou banco ou ledger alterados")
    refused("retomada com migration destrutiva pendente", failing.c30.reconcile, values)
    failing.rollback(values, app)
    check(values["C30_RELEASE"] == previous and not (c30.STATE / c30.UPDATE_JOURNAL).exists()
          and state() == before and not failing.unhealthy(values), "retorno da destrutiva não aplicada")
    passed("destrutiva recusada sem autorização por arquivo e SHA; falha reverte tabela e ledger.")

    path, sha = release(source, drop)
    tool = load_update(path, c30.STATE)
    bound = [f"{name}@{sha}"]
    tool.apply(values, sha, [name], app, [name], bound, bound)
    after = state()
    check(after[0] == before[0] and int(after[1]) == int(before[1]) + 1 and after[2] == "f"
          and containers(values) == ids and not (c30.STATE / c30.UPDATE_JOURNAL).exists(), "aplicação autorizada")
    refused("retorno de código após migration destrutiva", tool.rollback, values, app)
    check(values["C30_RELEASE"] == sha, "retorno recusado alterou a versão")
    passed("destrutiva autorizada aplicada só à tabela sintética; registros preservados e retorno recusado.")
    return path


def verify_migration_recovery(values, app, source, releases):
    """Migration que falha sem commit, worker deixado pausado e correção por um SHA descendente."""
    name = "20990101000001_ensaio_c30_regra.sql"
    failing_path, failing_sha = new_release(app, source, {f"supabase/migrations/{name}": lambda text: (
        "begin;\ndo $$ begin raise exception 'ensaio'; end $$;\ncommit;\n")}, releases)
    failing = load_update(failing_path, c30.STATE)
    previous, before = values["C30_RELEASE"], snapshot(values)
    refused("migration sem decisão sobre o retorno", failing.apply, values, failing_sha, [name], app)
    check(not (c30.STATE / c30.UPDATE_JOURNAL).exists(), "recusa deixou registro")
    refused("migration que falha no banco", failing.apply, values, failing_sha, [name], app, [name])
    check((c30.STATE / c30.UPDATE_JOURNAL).exists(), "falha sem registro")
    refused("retomada com migration pendente", failing.c30.reconcile, values)
    # Como uma execução morta durante a conferência do worker.
    c30.docker("pause", f"{values['C30_PROJECT']}-satisfaction-worker-1")
    failing.rollback(values, app)
    check(values["C30_RELEASE"] == previous and not (c30.STATE / c30.UPDATE_JOURNAL).exists()
          and not failing.unhealthy(values) and snapshot(values) == before, "retorno da migration não aplicada")
    passed("migration que falha sem commit: nada aplicado, worker pausado recuperado e retorno concluído.")

    refused("migration que falha novamente", failing.apply, values, failing_sha, [name], app, [name])
    fix_path, fix_sha = new_release(app, failing_path, {f"supabase/migrations/{name}": lambda text: (
        "begin;\ncreate or replace function private.ensaio_c30_regra() returns int language sql as 'select 1';\n"
        "commit;\n")}, releases)
    fix = load_update(fix_path, c30.STATE)
    fix.apply(values, fix_sha, [name], app, [name])
    check(values["C30_RELEASE"] == fix_sha and not (c30.STATE / c30.UPDATE_JOURNAL).exists()
          and c30.sql(values, "select private.ensaio_c30_regra()") == "1" and snapshot(values) == before,
          "correção por SHA descendente")
    refused("retorno de código após migration sem compatibilidade garantida", fix.rollback, values, app)
    check(values["C30_RELEASE"] == fix_sha, "retorno recusado alterou a versão")
    passed("correção adiante por SHA descendente; retorno de código recusado após a migration aplicada.")


def verify_first_up_recovery(values, app, releases):
    """B1: atualização só de ferramenta, como a primeira adoção, falhando antes de qualquer recriação."""
    source, previous = (app / "current").resolve(), values["C30_RELEASE"]
    path, sha = new_release(app, source, {"infra/c30/update.py": lambda text: text + "\n# ensaio C30\n"}, releases)
    tool = load_update(path, c30.STATE)
    ids, before, real_up = containers(values), snapshot(values), tool.c30.up

    def broken(values_, *services, **options):
        tool.c30.refuse("falha sintética no primeiro up.")

    for recovery in ("rollback", "apply"):
        with patch.object(tool.c30, "up", broken):
            refused("falha no primeiro up", tool.apply, values, sha, [], app)
        check((c30.STATE / c30.UPDATE_JOURNAL).exists() and (app / "current").resolve() == path.resolve()
              and c30.read_env(Path(values["C30_CONFIG_DIR"]))["C30_RELEASE"] == sha, "falha sem registro coerente")
        refused("retomada após falha no primeiro up", tool.c30.reconcile, values)
        values.update(c30.read_env(Path(values["C30_CONFIG_DIR"])))  # Como uma execução nova da ferramenta.
        if recovery == "rollback":
            tool.rollback(values, app)
            expected, checkout = previous, source
        else:
            tool.apply(values, sha, [], app)
            expected, checkout = sha, path
        check(c30.read_env(Path(values["C30_CONFIG_DIR"]))["C30_RELEASE"] == expected
              and (app / "current").resolve() == checkout.resolve() and containers(values) == ids
              and snapshot(values) == before and not (c30.STATE / c30.UPDATE_JOURNAL).exists(),
              "recuperação por " + recovery)
    check(real_up is tool.c30.up, "substituição não desfeita")
    passed("falha no primeiro up: registro mantido e recuperação por rollback e por apply, sem recriar contêineres.")


def variant(pdf):
    """Mesmo formulário com bytes diferentes, para não ser tratado como duplicata."""
    start = pdf.rindex(b"startxref")
    return pdf[:start] + b"%" + uuid4().hex.encode() + b"\n" + pdf[start:]


def shared_units(values, client, admin_token, role, second_manager, second_unit, pdf):
    """O consumidor já está provisionado: nada abaixo toca o host por unidade."""
    def research_for(token, unit, name):
        return client.json("POST", "/rest/v1/rpc/sat04_save_research", (200,), "criação da pesquisa",
                           token=token, body={"p_name": name, "p_competence": "2097-01-01", "p_unit": unit})

    process_pdf(values, client, second_manager, research_for(second_manager, second_unit, "Segunda unidade"), pdf)
    passed("segunda unidade processada em sequência pelo mesmo consumidor.")

    unit = str(uuid4())
    c30.sql(values, f"insert into core.units(id,code,name) values ('{unit}','ENSAIO-3','Unidade sintética posterior')")
    email, password = "gestor-ensaio-3@c30-ensaio.test", "Definitiva-" + uuid4().hex
    created = client.json("POST", "/auth/v1/identity/users", (201,), "cadastro posterior", token=admin_token,
                          headers={"Origin": ORIGIN},
                          body={"operation": str(uuid4()), "name": "Gestor posterior", "email": email,
                                "roleId": role, "unitId": unit, "sectorId": None, "verified": True})
    first = client.login(email, created["temporaryPassword"])
    client.json("POST", "/auth/v1/identity/me/password", (200,), "troca da senha posterior", token=first,
                headers={"Origin": ORIGIN},
                body={"operation": str(uuid4()), "password": password, "confirmation": password,
                      "currentPassword": created["temporaryPassword"]})
    token = client.login(email, password)
    process_pdf(values, client, token, research_for(token, unit, "Unidade posterior"), variant(pdf))
    passed("unidade cadastrada depois do provisionamento processada sem ação no host.")


def verify_anonymous_surface(values, client):
    """O gateway não exige apikey: a fronteira precisa estar no Identity, nos grants e na RLS."""
    for method, path, schema in (("GET", "/rest/v1/profiles?select=id", "core"),
                                 ("GET", "/rest/v1/units?select=id", "core"),
                                 ("GET", "/rest/v1/inspections?select=id", "audit"),
                                 ("GET", "/rest/v1/plans?select=id", "action_plans"),
                                 ("POST", "/rest/v1/rpc/sat04_create_manual", "public"),
                                 ("GET", "/storage/v1/bucket", "public"),
                                 ("GET", "/auth/v1/admin/users", "public")):
        status, _, _ = client.call(method, path, headers={"Accept-Profile": schema, "Content-Profile": schema})
        check(status >= 400, f"sem apikey aceitou {path}: HTTP {status}")
    exposed = "('public','graphql_public','core','audit','action_plans','abc')"
    relations = c30.sql(values, f"""select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
        where n.nspname in {exposed} and c.relkind in ('r','v','m','p','f')
        and (has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE')
          or has_any_column_privilege('anon',c.oid,'SELECT,INSERT,UPDATE'))""", user="supabase_admin")
    check(relations == "0", "anônimo com privilégio em relações: " + relations)
    open_tables = c30.sql(values, f"""select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
        where n.nspname in {exposed} and c.relkind in ('r','p') and not c.relrowsecurity""", user="supabase_admin")
    check(open_tables == "0", "tabela exposta sem RLS: " + open_tables)
    functions = c30.sql(values, f"""select n.nspname||'.'||p.proname from pg_proc p
        join pg_namespace n on n.oid=p.pronamespace where n.nspname in {exposed}
        and has_schema_privilege('anon',n.oid,'USAGE') and has_function_privilege('anon',p.oid,'EXECUTE')
        order by 1""", user="supabase_admin").split()
    check(functions == ["graphql_public.graphql", "public.identity_pre_request"],
          "funções do anônimo: " + ", ".join(functions))


def verify_admin_recovery(values, client, email, old_password):
    session = client.json("POST", "/auth/v1/token?grant_type=password", (200,), "sessão anterior",
                          body={"email": email, "password": old_password})
    new_password = "Recuperada-" + uuid4().hex

    def audit():
        return c30.sql(values, """select count(*) filter (where action='identity_recovery_started') || '/' ||
            count(*) filter (where action='identity_recovery_complete') from core.system_audit_log""")

    def login(password):
        return client.call("POST", "/auth/v1/token?grant_type=password",
                           body={"email": email, "password": password})[0]

    def me(token):
        return client.call("GET", "/auth/v1/identity/me", token=token, headers={"Origin": ORIGIN})[0]

    for function in ("private.identity_recovery_begin(text)", "private.identity_recovery_finish(uuid,uuid)"):
        check(c30.sql(values, f"""select bool_or(has_function_privilege(r,'{function}','execute'))
            from unnest(array['anon','authenticated','service_role','gg_identity']) r""") == "f",
              "recuperação concedida a cliente ou serviço")
    refused("recuperação de conta comum", c30.recover_admin, values, "gestor-ensaio-1@c30-ensaio.test", new_password)
    refused("recuperação de conta inexistente", c30.recover_admin, values, "ninguem@c30-ensaio.test", new_password)
    refused("senha curta", c30.recover_admin, values, email, "curta")
    check(audit() == "0/0" and me(session["access_token"]) == 200, "negativa alterou o estado")

    # Falha no Auth: a conta fica fechada, inclusive para a senha antiga, até a repetição.
    with patch.object(c30, "auth_admin", return_value="500"):
        refused("Auth indisponível", c30.recover_admin, values, email, new_password)
    check(login(old_password) >= 400 and me(session["access_token"]) >= 400, "quarentena não fechou a conta")

    c30.recover_admin(values, email, new_password)
    check(login(old_password) >= 400, "senha antiga aceita")
    check(me(session["access_token"]) >= 400, "sessão anterior aceita")
    status, _, _ = client.call("POST", "/auth/v1/token?grant_type=refresh_token",
                               body={"refresh_token": session["refresh_token"]})
    check(status >= 400, "renovação anterior aceita")
    check(me(client.login(email, new_password)) == 200, "senha nova sem acesso")
    check(audit() == "2/1", "auditoria divergente: " + audit())


def verify_backup_profile(values, data):
    project = values["C30_PROJECT"]
    backup.use_profile("gaucha-c30")
    backup.PROJECT, backup.STORAGE, backup.PGDATA = project, data / "storage", str(data / "postgres")
    images = {name: c30.docker("inspect", "-f", "{{.Image}}", f"{project}-{name}-1")
              for name in ("db", *backup.WRITERS)}
    containers = backup.target({"instance_id": values["C30_INSTANCE_ID"], "images": images})
    ids = {name: containers[name]["Id"] for name in backup.WRITERS}
    for name in backup.WRITERS:
        c30.docker("stop", "-t", "60" if name == "storage" else "15", ids[name])
    for name in backup.WRITERS:
        state = backup.inspect(name, ids[name])["State"]
        check(state["ExitCode"] in (0, 143) and not state["OOMKilled"], f"parada forçada de {name}")
        check(name != "storage" or state["ExitCode"] == 0, "Storage sem parada limpa")
    backup.quiet_db(containers["db"]["Id"])
    c30.reconcile(values)


def main():
    os.umask(0o077)  # O mesmo do operador na C30.
    if os.environ.get("CI") != "true" and os.environ.get("C30_REHEARSAL") != "descartavel":
        raise SystemExit("Ensaio permitido somente em CI ou com C30_REHEARSAL=descartavel.")
    temporary = Path(tempfile.mkdtemp(prefix="c30-ensaio-", dir=os.environ.get("RUNNER_TEMP")))
    try:
        rehearse(temporary)
    finally:
        shutil.rmtree(temporary, ignore_errors=True)
    print("Ensaio C30 concluído.")


if __name__ == "__main__":
    main()
