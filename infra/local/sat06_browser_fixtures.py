"""Fixtures sintéticas para a SAT-06 no notebook ou no runner autorizado."""
import base64
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import time
from uuid import uuid4

from sat05_runtime_proof import SOURCE, account, docker, sql

ROOT = Path(__file__).resolve().parents[2]
PROJECT = "gaucha-gestao-local"


def browser_actors(project, unit, other_unit):
    people = {}
    for name, scope, role in (
        ("manager", unit, "satisfaction_manager"),
        ("viewer", unit, "satisfaction_viewer"),
        ("other", other_unit, "satisfaction_manager"),
    ):
        user_id = str(uuid4())
        email = f"sat06-{name}-{user_id}@example.test"
        password = secrets.token_hex(24)
        account(project, user_id, email, password)
        sql(project, f"""begin;
          insert into private.identity_credentials(user_id,state) values ('{user_id}','active');
          update core.profiles set display_name='SAT-06 {name}' where id='{user_id}';
          insert into core.user_role_assignments(user_id,role_id,scope_type,unit_id)
            select '{user_id}',id,'unit','{scope}' from core.roles where key='{role}';
          commit;""")
        people[name] = {"id": user_id, "email": email, "password": password}
    return people


def create_unit(project, label):
    user_id = str(uuid4())
    sql(project, f"""insert into core.units(id,code,name)
      values ('{user_id}','SAT06-{user_id[:8]}','SAT-06 Unidade sintética {label}');""")
    return user_id


def browser_pdf(project):
    data = docker(project, "satisfaction-worker", ["python", "-B", "-c", """
import sys
ns={'__name__':'sat06_pdf_fixture'}
exec(compile(sys.stdin.buffer.read(),'synthetic_pdf.py','exec'),ns)
pages=ns['synthetic_pages']()
sys.stdout.buffer.write(ns['pdf_bytes']([pages[0],pages[2]]))
"""], SOURCE.read_bytes())
    return base64.b64encode(data).decode()


def browser_input(project, unit, other):
    return {**browser_actors(project, unit, other), "units": [unit, other], "pdf": browser_pdf(project)}


def run_browser(project, data):
    subprocess.run(
        ["node", "tests/integration/sat06-browser.mjs", project], cwd=ROOT,
        input=json.dumps(data).encode(), check=True, timeout=270,
    )


def verify_ci_browser(project, credentials, unit):
    # Somente no Compose descartável. Não cria administrador no notebook.
    if os.environ.get("GITHUB_ACTIONS") != "true" or not re.fullmatch(r"gg-identity-ci-\d+-\d+", project):
        raise SystemExit("Administrador sintético restrito à CI.")
    data = browser_input(project, unit, create_unit(project, "B"))
    for name in ("admin", "target"):
        uid = str(uuid4())
        email = f"sat06-{name}-{uid}@example.test"
        password = secrets.token_hex(24)
        account(project, uid, email, password)
        sql(project, f"""begin;
          insert into private.identity_credentials(user_id,state) values ('{uid}','active');
          update core.profiles set display_name='SAT-06 {name}' where id='{uid}';
          commit;""")
        data[name] = {"id": uid, "email": email, "password": password}
    sql(project, f"""insert into core.user_role_assignments(user_id,role_id,scope_type)
      select '{data["admin"]["id"]}',id,'global' from core.roles where key='platform_administrator'""")
    data["anon"] = credentials["anon"]
    screenshots = Path(os.environ["RUNNER_TEMP"]) / "sat06-screenshots"
    screenshots.mkdir(exist_ok=True)
    data["screenshots"] = str(screenshots)
    from ci_timing import step
    step("sat06-navegador-capturas")
    run_browser(project, data)
    if sql(project, f"""select count(*)=2 and bool_and(not a.active and a.granted_by='{data["admin"]["id"]}')
        and count(distinct r.key)=2 from core.user_role_assignments a join core.roles r on r.id=a.role_id
        where a.user_id='{data["target"]["id"]}' and r.key in ('satisfaction_manager','satisfaction_viewer')""") != "t":
        raise SystemExit("Delegação e revogação SAT-06-R02 divergentes.")


def prepare_notebook():
    # Esta entrada só seleciona o backend pessoal confirmado no loopback.
    import runpy

    from sat05_runtime_proof import technical_session

    local_root = Path.home() / ".config/gaucha-gestao"
    profile = local_root / "sat05/profile.env"
    backend = local_root / "backend.env"
    identity = local_root / "identity.env"
    fixture = local_root / "sat06-homologacao.json"
    if fixture.exists() or not all(path.is_file() for path in (profile, backend, identity)):
        raise SystemExit("Confira a preparação SAT-06 existente e os arquivos privados do DEV.")
    if sql(PROJECT, """select private.identity_enabled() and not satisfaction_control.runtime_enabled()
        and not exists(select from satisfaction_control.consumers)
        and not exists(select from pg_roles where rolname in
          ('satisfaction_ingest_login','satisfaction_transfer_login','satisfaction_consumer_local') and rolcanlogin)
        and to_regprocedure('public.sat06_units(uuid)') is not null""") != "t":
        raise SystemExit("Baseline SAT-06 incompatível. Confirme o DEV pessoal e os consumidores existentes.")
    port = subprocess.check_output(["docker", "port", f"{PROJECT}-kong-1", "8000/tcp"], text=True).strip()
    addresses = port.splitlines()
    if "127.0.0.1:54321" not in addresses or any(
        address not in {"127.0.0.1:54321", "[::1]:54321"} for address in addresses
    ):
        raise SystemExit("Kong fora do loopback esperado.")

    technical_id = str(uuid4())
    technical_email = f"sat06-worker-{technical_id}@example.test"
    profile_env = runpy.run_path(str(ROOT / "infra/local/local-dev.py"))["private_values"](profile)
    passwords = {
        name: Path(profile_env[f"SAT05_{name.upper()}_PASSWORD_FILE"]).read_text().strip()
        for name in ("worker", "ingest", "transfer")
    }
    if any(not re.fullmatch(r"[a-fA-F0-9]{32,128}", password) for password in passwords.values()):
        raise SystemExit("Formato inesperado das senhas privadas de runtime.")
    base = ["docker", "compose", "-p", PROJECT, "--env-file", str(backend), "--env-file", str(identity),
            "-f", "infra/local/compose.yaml", "-f", "infra/local/compose.identity.yaml"]
    runtime = [*base, "--env-file", str(profile), "-f", "infra/local/compose.sat05.yaml", "--profile", "sat05"]
    environment = {**os.environ, "SAT05_CONSUMERS": json.dumps({technical_email: technical_id})}
    subprocess.run([*runtime, "config", "--quiet"], cwd=ROOT, env=environment, check=True)
    subprocess.run([*runtime, "up", "-d", "--build", "--wait", "--wait-timeout", "120",
                    "db", "kong", "satisfaction-upload", "satisfaction-transfer", "satisfaction-worker"],
                   cwd=ROOT, env=environment, check=True)
    unit, other = create_unit(PROJECT, "A"), create_unit(PROJECT, "B")
    data = browser_input(PROJECT, unit, other)
    technical_password = secrets.token_hex(24)
    account(PROJECT, technical_id, technical_email, technical_password, technical=True)
    worker, matched_user, session = technical_session(PROJECT, technical_email, technical_password)
    if matched_user != technical_id:
        raise SystemExit("Titularidade técnica divergente.")
    data["technical"] = technical_id
    file_descriptor = os.open(fixture, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(file_descriptor, "w") as stream:
        json.dump(data, stream)
    sql(PROJECT, f"""begin;
      select satisfaction_control.register_consumer('{technical_id}','satisfaction_consumer_local','{unit}');
      alter role satisfaction_consumer_local password '{passwords["worker"]}';
      alter role satisfaction_ingest_login password '{passwords["ingest"]}' login;
      alter role satisfaction_transfer_login password '{passwords["transfer"]}' login;
      update satisfaction_control.settings set enabled=true;
      select satisfaction_control.bind_consumer('{technical_id}','{session}',1);
      commit;""")
    # Encerrar o cliente docker attach mantém o worker sob Compose. As credenciais só
    # atravessam stdin e não entram no inventário humano.
    with subprocess.Popen(
        ["docker", "attach", "--sig-proxy=false", f"{PROJECT}-satisfaction-worker-1"],
        stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    ) as process:
        process.stdin.write(worker + b"\n")
        process.stdin.flush()
        time.sleep(1)
        process.kill()
        process.wait(timeout=10)
    print(f"Fixtures SAT-06 disponíveis no inventário privado {fixture}.")
    print("Perfil SAT-05 habilitado para a unidade sintética. Vite permanece no checkout principal.")


if __name__ == "__main__":
    prepare_notebook()
