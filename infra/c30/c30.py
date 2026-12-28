#!/usr/bin/env python3
"""Instalação e retomada persistentes da Gaúcha Gestão. Ver docs/operations/C30_INSTALLATION.md.

Compatível com Python 3.10 (Ubuntu 22.04). Toda operação confere a configuração privada,
a máquina para a qual ela foi criada e, com o banco no ar, o marcador da instância.
"""
import argparse
import contextlib
import fcntl
import getpass
import hashlib
import ipaddress
import json
import os
import re
import runpy
import secrets
import socket
import subprocess
import sys
from pathlib import Path
from tempfile import NamedTemporaryFile
from uuid import uuid4

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path[:0] = [str(HERE), str(ROOT / "infra/local")]  # Com `python3 -I` a pasta do script não entra sozinha.
import sat05_notebook  # noqa: E402
import sat05_runtime_proof  # noqa: E402
import migration_guard  # noqa: E402

local_dev = runpy.run_path(str(ROOT / "infra/local/local-dev.py"))

CONFIG = Path("/etc/gaucha-gestao/c30")
STATE = Path("/var/lib/gaucha-backup")
MACHINE_ID = Path("/etc/machine-id")
# Dados no SSD, em volume separado da raiz e do Docker.
DATA_MOUNT = "/home"
DOCKER_HOST = "unix:///var/run/docker.sock"
WORKER_ROLE = "satisfaction_consumer_c30"
# Presente somente enquanto uma atualização (update.py) não terminou. Bloqueia a retomada automática.
UPDATE_JOURNAL = "c30-update.json"
BASE = ("db", "auth", "rest", "storage", "identity", "kong")
SATISFACTION = ("satisfaction-upload", "satisfaction-transfer", "satisfaction-worker")
SECRETS = ("sat05_ingest_password", "sat05_transfer_password", "sat05_worker_password")
KEYS = (
    "C30_ENVIRONMENT", "C30_PROJECT", "C30_HOST_ID", "C30_INSTANCE_ID", "C30_ORIGIN", "C30_RELEASE",
    "C30_DATA_ROOT", "C30_CONFIG_DIR", "C30_MOUNT", "C30_API_PORT", "C30_SAT_PREFIX", "C30_RUNTIME_UID",
    "POSTGRES_PASSWORD", "JWT_SECRET", "ANON_KEY", "SERVICE_ROLE_KEY", "C30_IDENTITY_PASSWORD",
    "SAT05_CONSUMERS",
)


class Refused(SystemExit):
    pass


def refuse(message):
    raise Refused("C30: " + message)


def run(args, *, text_input=None, capture=True, env=None, timeout=120):
    # Nunca incluir argv, entrada ou stderr em mensagens: podem conter credenciais.
    result = subprocess.run(args, input=text_input, text=True, capture_output=capture, env=env,
                            timeout=timeout)
    if result.returncode != 0:
        refuse("falha em " + " ".join(args[:2]) + ".")
    return (result.stdout or "").strip()


def docker(*args, **options):
    return run(["docker", "--host", DOCKER_HOST, *args], **options)


def check_private(path, directory=False):
    info = path.lstat()
    if path.is_symlink() or info.st_uid != os.geteuid() or info.st_mode & 0o077 or path.is_dir() != directory:
        refuse(f"{path} deve ser privado e pertencer ao operador.")


def parse_origin(value):
    if not re.fullmatch(r"https://[a-z0-9]([a-z0-9.-]{0,200}[a-z0-9])?(:[0-9]{1,5})?", value):
        refuse("informe uma origem HTTPS exata, sem caminho, barra final ou curinga.")
    return value


def parse_prefix(value):
    try:
        network = ipaddress.ip_network(value + ".0/24")
    except ValueError:
        refuse("prefixo de rede SAT-05 inválido.")
    if not network.is_private:
        refuse("a rede SAT-05 deve ser privada.")
    return value


def read_env(config):
    check_private(config, directory=True)
    path = config / "c30.env"
    check_private(path)
    values = {}
    for line in path.read_text().splitlines():
        key, separator, value = line.partition("=")
        if not separator or key not in KEYS or key in values:
            refuse("c30.env contém chave desconhecida ou repetida.")
        values[key] = value[1:-1] if value.startswith("'") and value.endswith("'") else value
    return values


def settings(config):
    values = read_env(config)
    if set(KEYS) - set(values):
        refuse("c30.env incompleto.")
    if values["C30_ENVIRONMENT"] != "c30_persistent":
        refuse("ambiente não autorizado.")
    if values["C30_HOST_ID"] != MACHINE_ID.read_text().strip():
        refuse("a configuração pertence a outra máquina.")
    if not re.fullmatch(r"gaucha-c30(-ensaio-[0-9]+)?", values["C30_PROJECT"]):
        refuse("nome de projeto não autorizado.")
    if not re.fullmatch(r"[a-f0-9]{32}", values["C30_INSTANCE_ID"]):
        refuse("instância inválida.")
    if Path(values["C30_CONFIG_DIR"]) != config:
        refuse("diretório de configuração divergente.")
    parse_origin(values["C30_ORIGIN"])
    parse_prefix(values["C30_SAT_PREFIX"])
    return values


def atomic_private(path, content):
    with NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as stream:
        stream.write(content)
        stream.flush()
        os.fsync(stream.fileno())
    Path(stream.name).replace(path)


def write_env(config, values):
    atomic_private(config / "c30.env", "".join(
        f"{key}='{values[key]}'\n" if key == "SAT05_CONSUMERS" else f"{key}={values[key]}\n" for key in KEYS))


def release():
    value = run(["git", "-c", f"safe.directory={ROOT}", "-C", str(ROOT), "rev-parse", "HEAD"])
    dirty = run(["git", "-c", f"safe.directory={ROOT}", "-C", str(ROOT), "status", "--porcelain",
                 "--untracked-files=no"])
    return value + ("-dirty" if dirty else "")


def check_mount(values):
    if values["C30_MOUNT"]:
        root = Path(values["C30_DATA_ROOT"])
        if not os.path.ismount(values["C30_MOUNT"]) or Path(values["C30_MOUNT"]) not in root.parents:
            refuse("o volume exigido não está montado sob os dados.")
    for name in ("postgres", "db-config", "storage"):
        path = Path(values["C30_DATA_ROOT"]) / name
        if path.is_symlink() or not path.is_dir():
            refuse(f"diretório de dados ausente: {path}. Não recriar sem investigar.")


def init(config, origin, data_root, *, mount=DATA_MOUNT, api_port=54321, prefix="172.30.248",
         runtime_uid=61005, project="gaucha-c30"):
    parse_origin(origin)
    parse_prefix(prefix)
    data_root = Path(data_root).resolve()
    if mount and (not os.path.ismount(mount) or Path(mount) not in data_root.parents):
        refuse("o volume exigido não está montado sob os dados.")
    if config.exists() and any(config.iterdir()):
        refuse("configuração já existe. Nada foi sobrescrito.")
    if data_root.exists() and any(data_root.iterdir()):
        refuse("o diretório de dados não está vazio.")
    config.mkdir(mode=0o700, parents=True, exist_ok=True)
    config.chmod(0o700)
    config = config.resolve()
    data_root.mkdir(mode=0o700, parents=True, exist_ok=True)
    for name, mode in (("postgres", 0o700), ("db-config", 0o755), ("storage", 0o755)):
        (data_root / name).mkdir()
        (data_root / name).chmod(mode)  # Independe do umask do operador.
    (config / "secrets").mkdir(mode=0o700)
    for name in SECRETS:
        path = config / "secrets" / name
        local_dev["private_file"](path, secrets.token_hex(32).encode())
        if os.geteuid() == 0:
            os.chown(path, runtime_uid, runtime_uid)
            path.chmod(0o400)
    hba = (ROOT / "infra/local/config/pg_hba.sat05.conf").read_text().replace("172.30.248.", prefix + ".")
    (config / "pg_hba.conf").write_text(hba)
    (config / "pg_hba.conf").chmod(0o644)  # Lido pelo usuário postgres do contêiner.
    secret = secrets.token_hex(48)
    values = dict(
        C30_ENVIRONMENT="c30_persistent", C30_PROJECT=project, C30_HOST_ID=MACHINE_ID.read_text().strip(),
        C30_INSTANCE_ID=secrets.token_hex(16), C30_ORIGIN=origin, C30_RELEASE=release(),
        C30_DATA_ROOT=str(data_root), C30_CONFIG_DIR=str(config), C30_MOUNT=mount, C30_API_PORT=str(api_port),
        C30_SAT_PREFIX=prefix, C30_RUNTIME_UID=str(runtime_uid if os.geteuid() == 0 else os.geteuid()),
        POSTGRES_PASSWORD=secrets.token_hex(32), JWT_SECRET=secret,
        ANON_KEY=local_dev["jwt"](secret, "anon"), SERVICE_ROLE_KEY=local_dev["jwt"](secret, "service_role"),
        C30_IDENTITY_PASSWORD=secrets.token_hex(32), SAT05_CONSUMERS="",
    )
    local_dev["private_file"](config / "c30.env", b"")
    write_env(config, values)
    print("Configuração criada. Segredos não são exibidos.")


def compose_command(values, here=HERE):
    return ["docker", "--host", DOCKER_HOST, "compose", "--project-name", values["C30_PROJECT"],
            "--env-file", str(Path(values["C30_CONFIG_DIR"]) / "c30.env"), "-f", str(here / "compose.yaml")]


def compose(values, *args, timeout=1800, capture=False, here=HERE, release_tag=None):
    # Variáveis do shell têm precedência sobre --env-file: partir de um ambiente limpo.
    env = {key: os.environ[key] for key in ("PATH", "HOME") if key in os.environ}
    if release_tag:
        env["C30_RELEASE"] = release_tag
    return run([*compose_command(values, here), *args], env=env, timeout=timeout, capture=capture)


def up(values, *services, extra=(), here=HERE):
    compose(values, "up", "-d", "--no-build", "--pull", "never", "--wait", "--wait-timeout", "240",
            *extra, *services, here=here)


def sql(values, query, *, user="postgres", timeout=120):
    return run(["docker", "--host", DOCKER_HOST, "exec", "-i", f"{values['C30_PROJECT']}-db-1", "psql",
                "-X", "-qAt", "-h", "127.0.0.1", "-U", user, "-d", "postgres", "-v", "ON_ERROR_STOP=1"],
               text_input="set client_min_messages = error;\n" + query, timeout=timeout)


def check_marker(values):
    target = sql(values, "select environment || ':' || instance_id from infra_control.target", user="supabase_admin")
    if target != "c30_persistent:" + values["C30_INSTANCE_ID"]:
        refuse("o banco não é a instância desta configuração.")


def overlapping(prefix, subnets):
    ours = ipaddress.ip_network(prefix + ".0/27")
    result = []
    for subnet in subnets:
        try:
            network = ipaddress.ip_network(subnet, strict=False)
        except ValueError:
            continue
        if network.version == 4 and network.prefixlen > 0 and ours.overlaps(network):
            result.append(subnet)
    return result


def unreadable():
    """O contêiner lê estes arquivos com usuário próprio. Um clone com umask restritivo os esconde."""
    return [f"Checkout sem leitura para os contêineres: {path}. Clonar com umask 022."
            for path in (HERE / "db-init/99-c30-target.sql", ROOT / "apps/core-identity/server.mjs",
                         ROOT / "apps/satisfaction/sat05_worker.py") if not path.stat().st_mode & 0o004]


def preflight(values):
    """Somente leitura. Devolve a lista de impedimentos."""
    problems = []
    engine = docker("version", "--format", "{{.Server.Version}}")
    if int(engine.split(".")[0]) < 28:
        problems.append(f"Docker Engine {engine}: a rede isolada do SAT-05 exige 28 ou superior.")
    own = values["C30_PROJECT"] + "_"
    subnets = []
    for network in docker("network", "ls", "-q").split():
        name, *found = docker("network", "inspect", "-f",
                              "{{.Name}}{{range .IPAM.Config}} {{.Subnet}}{{end}}", network).split()
        if not name.startswith(own):
            subnets += found
    conflicts = overlapping(values["C30_SAT_PREFIX"], subnets)
    if conflicts:
        problems.append("Rede SAT-05 sobrepõe redes existentes: " + ", ".join(conflicts))
    running = docker("ps", "-q", "--filter", "label=com.docker.compose.project=" + values["C30_PROJECT"])
    if not running:
        with socket.socket() as probe:
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                probe.bind(("127.0.0.1", int(values["C30_API_PORT"])))
            except OSError:
                problems.append(f"Porta {values['C30_API_PORT']} ocupada.")
    problems += unreadable()
    try:
        check_mount(values)
    except Refused as error:
        problems.append(str(error))
    return problems


def migration_files():
    files = local_dev["migrations"]()
    names = [file.stem.split("_", 1) for file in files]
    if not files or len({version for version, _ in names}) != len(names) or any(
            not re.fullmatch(r"[0-9]+", version) or not re.fullmatch(r"[a-zA-Z0-9_]+", name)
            for version, name in names):
        refuse("migrations ausentes, repetidas ou com nomes inválidos.")
    return files


def pending_migrations(files, ledger, hashes):
    """O ledger precisa ser um prefixo do checkout, com os mesmos bytes."""
    versions = [file.stem.split("_", 1)[0] for file in files]
    if ledger != versions[:len(ledger)]:
        refuse("o ledger não é um prefixo deste checkout.")
    for file in files[:len(ledger)]:
        if hashes.get(file.name) != hashlib.sha256(file.read_bytes()).hexdigest():
            refuse(f"migration aplicada diverge ou não tem registro de conteúdo: {file.name}.")
    return files[len(ledger):]


def migrate(values):
    check_marker(values)
    files = migration_files()
    ledger = local_dev["LEDGER"]
    sql(values, f"""begin;
      create schema if not exists supabase_migrations;
      create table if not exists {ledger}(version text primary key, statements text[], name text);
      revoke all on schema supabase_migrations from public;
      revoke all on {ledger} from public;
      commit;""")
    applied = sql(values, f"select version from {ledger} order by version;").splitlines()
    hashes = dict(line.split("|") for line in sql(
        values, "select version, sha256 from infra_control.migrations", user="supabase_admin").splitlines())
    pending = pending_migrations(files, applied, hashes)
    split = [file.name for file in pending if not migration_guard.single_transaction(file.read_text())]
    if split:  # Antes de executar qualquer arquivo: meia migration aplicada ficaria fora do ledger.
        refuse("migration sem transação única: " + ", ".join(split) + ".")
    for file in pending:
        version, name = file.stem.split("_", 1)
        # Folga para dados reais: desistir com o comando ainda rodando deixaria o resultado desconhecido.
        sql(values, local_dev["migration_batch"](file, version, name), timeout=1800)
        digest = hashlib.sha256(file.read_bytes()).hexdigest()
        sql(values, f"insert into infra_control.migrations values ('{file.name}','{digest}');",
            user="supabase_admin")
    sql(values, "notify pgrst, 'reload schema';")
    print(f"Migrations: {len(pending)} aplicadas agora, {len(files)} no ledger.")


def apply_privileged(values):
    source = (HERE / "privileged/sat05_persistent_acl.sql").read_text()
    prologue = ("begin;\nset local sat05.operator_scope = 'persistent_c30';\n"
                f"set local sat05.instance_id = '{values['C30_INSTANCE_ID']}';")
    sql(values, source.replace("begin;", prologue, 1), user="supabase_admin")
    print("ACL SAT-05 do ambiente persistente verificada.")


def install(values):
    problems = preflight(values)
    if problems:
        refuse("pré-voo reprovado. " + " ".join(problems))
    if values["C30_RELEASE"].endswith("-dirty") and values["C30_PROJECT"] == "gaucha-c30":
        refuse("a instalação persistente exige checkout sem alterações locais.")
    if docker("ps", "-aq", "--filter", "label=com.docker.compose.project=" + values["C30_PROJECT"]):
        refuse("o projeto já possui contêineres. Instalação não se repete.")
    compose(values, "build")
    compose(values, "pull", "--ignore-buildable")
    up(values, "db", "auth", "storage")
    migrate(values)
    apply_privileged(values)
    sql(values, f"alter role gg_identity login password '{values['C30_IDENTITY_PASSWORD']}';")
    up(values, *BASE)
    print("Base instalada com Identity desabilitado. Próximo passo: comando admin.")


def auth_admin(values, method, path, payload):
    """API administrativa do Auth, chamada de dentro do Identity. O corpo vai pela entrada, nunca por argv."""
    return run(["docker", "--host", DOCKER_HOST, "exec", "-i", f"{values['C30_PROJECT']}-identity-1",
                "node", "--input-type=module", "-e", """
import {readFileSync} from 'node:fs';
const [method, path] = process.argv.slice(1);
const response = await fetch('http://auth:9999' + path, {
  method, redirect:'error', signal:AbortSignal.timeout(15000),
  headers:{Authorization:'Bearer '+process.env.GG_IDENTITY_AUTH_ADMIN_KEY, 'Content-Type':'application/json'},
  body:readFileSync(0)
});
process.stdout.write(String(response.status));
""", method, path], text_input=json.dumps(payload))


def create_account(values, user_id, email, password, *, name=None, technical=False):
    payload = {"id": user_id, "email": email, "password": password, "email_confirm": True}
    if name:
        payload["user_metadata"] = {"display_name": name}
    if technical:
        sql(values, f"insert into private.technical_provision_intents(user_id) values ('{user_id}')",
            user="supabase_admin")
        payload["app_metadata"] = {"gg_identity_kind": "technical"}
    if auth_admin(values, "POST", "/admin/users", payload) not in ("200", "201"):
        refuse("o Auth recusou a criação da conta.")


def check_admin_input(email, password):
    if not re.fullmatch(r"[^\s@']+@[^\s@']+\.[^\s@']+", email):
        refuse("informe um e-mail válido.")
    if not 12 <= len(password.encode()) <= 72:
        refuse("a senha do administrador deve ter de 12 a 72 bytes.")


def recover_admin(values, email, password):
    """D01: redefine a senha de um administrador ativo. Repetir é seguro e conclui uma tentativa parada."""
    check_marker(values)
    check_admin_input(email, password)
    target = sql(values, f"""select user_id || ' ' || operation_id
                             from private.identity_recovery_begin('{email.lower()}')""")
    if not target:
        refuse("o e-mail não é de um administrador ativo ou o Identity está desabilitado. Nada mudou.")
    user_id, operation = target.split()
    if auth_admin(values, "PUT", f"/admin/users/{user_id}", {"password": password}) != "200":
        refuse("o Auth recusou a senha nova. A conta segue em quarentena: execute o comando novamente.")
    if sql(values, f"select private.identity_recovery_finish('{user_id}','{operation}')") != "t":
        refuse("a recuperação não foi concluída. A conta segue em quarentena: execute o comando novamente.")
    print("Senha redefinida, sessões encerradas e recuperação registrada na auditoria.")


def admin(values, email, name, password):
    check_marker(values)
    check_admin_input(email, password)
    if not name.strip():
        refuse("informe o nome.")
    if sql(values, """select count(*) from core.user_role_assignments a join core.roles r on r.id=a.role_id
                      where r.key='platform_administrator'""") != "0":
        refuse("o administrador inicial já existe.")
    user_id = str(uuid4())
    create_account(values, user_id, email.lower(), password, name=name.strip())
    sql(values, f"""begin;
      select private.bootstrap_administrator('{user_id}');
      insert into private.identity_credentials(user_id,state,managed) values ('{user_id}','active',false);
      insert into private.identity_operators(user_id,provision,reset_password) values ('{user_id}',true,true);
      update private.identity_settings set enabled=true;
      commit;""")
    print("Administrador inicial criado e Identity habilitado.")


def satisfaction(values):
    check_marker(values)
    config = Path(values["C30_CONFIG_DIR"])
    workers = config / "workers.json"
    if workers.exists():
        refuse("o consumidor já foi provisionado.")
    if sql(values, "select private.identity_enabled()") != "t":
        refuse("Identity precisa estar habilitado.")
    user_id, email, password = str(uuid4()), f"sat05-{uuid4()}@tecnico.invalid", secrets.token_hex(24)
    create_account(values, user_id, email, password, technical=True)
    passwords = {name: (config / "secrets" / name).read_text().strip() for name in SECRETS}
    sql(values, f"""begin;
      select satisfaction_control.register_shared_consumer('{user_id}','{WORKER_ROLE}');
      alter role {WORKER_ROLE} password '{passwords['sat05_worker_password']}';
      alter role satisfaction_ingest_login password '{passwords['sat05_ingest_password']}' login;
      alter role satisfaction_transfer_login password '{passwords['sat05_transfer_password']}' login;
      update satisfaction_control.settings set enabled=true;
      commit;""", user="supabase_admin")
    atomic_private(workers, json.dumps([{"user": user_id, "email": email, "password": password,
                                         "generation": 1, "pending": True}]))
    values["SAT05_CONSUMERS"] = json.dumps({email: user_id}, separators=(",", ":"))
    write_env(config, values)
    compose(values, "up", "-d", "--no-build", "--pull", "never", "--force-recreate", "--no-deps",
            "satisfaction-transfer")
    print("Consumidor técnico compartilhado registrado.")
    reconcile(values)


@contextlib.contextmanager
def writers_lock():
    """Exclusão mútua entre retomada, captura de backup e atualização."""
    STATE.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (STATE / "writers.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def reconcile(values):
    """Sobe o que está parado, sem recriar, e retoma a sessão do worker. Idempotente."""
    with writers_lock():
        if (STATE / "thaw.json").exists():
            print("Captura de backup em andamento ou pendente: nada foi iniciado.")
            return
        if (STATE / UPDATE_JOURNAL).exists():
            refuse("atualização pendente: nada foi iniciado. Concluir com update.py apply ou rollback.")
        resume(values)


def resume(values, here=HERE):
    """Corpo da retomada. Quem chama detém writers_lock."""
    check_mount(values)
    keep = ("--no-recreate",)
    up(values, *BASE, extra=keep, here=here)
    check_marker(values)
    workers = Path(values["C30_CONFIG_DIR"]) / "workers.json"
    if not workers.exists():
        return
    up(values, *SATISFACTION, extra=keep, here=here)
    sat05_notebook.PROJECT = values["C30_PROJECT"]
    sat05_notebook.CONFIG = workers
    sat05_notebook.WORKERS = {"worker": WORKER_ROLE}
    sat05_notebook.main()


def web_env(values):
    # Somente valores públicos, incorporados ao bundle.
    print(f"VITE_SUPABASE_URL={values['C30_ORIGIN']}")
    print(f"VITE_SUPABASE_PUBLISHABLE_KEY={values['ANON_KEY']}")
    print("VITE_GG_IDENTITY_ENABLED=true")


def clean_process():
    os.umask(0o077)
    for key in [key for key in os.environ if key.startswith(("COMPOSE_", "DOCKER_"))]:
        del os.environ[key]
    os.environ["DOCKER_HOST"] = DOCKER_HOST


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, default=CONFIG)
    commands = parser.add_subparsers(dest="command", required=True)
    start = commands.add_parser("init", help="criar configuração e segredos novos")
    start.add_argument("--origin", required=True)
    start.add_argument("--data-root", required=True)
    for name, text in (("preflight", "conferir impedimentos sem alterar estado"),
                       ("install", "instalação limpa da base"),
                       ("reconcile", "partida e retomada"), ("web-env", "variáveis públicas do frontend")):
        commands.add_parser(name, help=text)
    first = commands.add_parser("admin", help="administrador inicial")
    first.add_argument("--email", required=True)
    first.add_argument("--name", required=True)
    recovery = commands.add_parser("recover-admin", help="recuperação emergencial de um administrador (D01)")
    recovery.add_argument("--email", required=True)
    commands.add_parser("satisfaction", help="consumidor SAT-05 compartilhado entre as unidades")
    args = parser.parse_args(argv)
    clean_process()
    if args.command == "init":
        init(args.config, args.origin, args.data_root)
        return
    values = settings(args.config.resolve())
    if args.command == "preflight":
        problems = preflight(values)
        if problems:
            refuse("pré-voo reprovado. " + " ".join(problems))
        print("Pré-voo sem impedimentos.")
    elif args.command == "admin":
        admin(values, args.email, args.name, getpass.getpass("Senha do administrador inicial: "))
    elif args.command == "recover-admin":
        password = getpass.getpass("Senha nova do administrador: ")
        if getpass.getpass("Repita a senha: ") != password:
            refuse("as senhas não conferem. Nada mudou.")
        recover_admin(values, args.email, password)
    else:
        {"install": install, "reconcile": reconcile, "web-env": web_env,
         "satisfaction": satisfaction}[args.command](values)


if __name__ == "__main__":
    main()
