#!/usr/bin/env python3
"""Atualização incremental da C30. Ver docs/operations/C30_INSTALLATION.md#atualização-incremental.

Executar a partir do checkout da versão pretendida. `plan` somente lê; `apply` atualiza apenas o que
mudou; `rollback` volta o código, nunca o schema, o banco ou os objetos.
"""
import argparse
import contextlib
import hashlib
import json
import os
import re
import shutil
import signal
import sys
import tempfile
import time
from datetime import datetime, timezone
from http.client import HTTPConnection
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import c30  # noqa: E402
import migration_guard  # noqa: E402

APP = Path("/opt/gaucha-gestao/c30")
ROOT = c30.ROOT
LAST = "c30-update-last.json"
LOG = "c30-updates.log"
# SHA do frontend publicado em diretório sem SHA no nome, como o da instalação inicial.
WEB = "c30-web.json"
MINIMUM_FREE = 5 * 1024 ** 3
SERVICES = (*c30.BASE, *c30.SATISFACTION)
# Imagens próprias, identificadas por C30_RELEASE, e o serviço que constrói cada uma.
BUILT = {"db": "db", "identity": "identity", "kong": "kong", "satisfaction": "satisfaction-upload"}
# Bytes copiados para as imagens. Um teste confere esta tabela contra os Dockerfiles.
INPUTS = {
    "identity": ("apps/core-identity/Dockerfile", "apps/core-identity/package", "apps/core-identity/server.mjs",
                 "apps/core-identity/storage.mjs", "apps/core-identity/origins.mjs"),
    "satisfaction": ("apps/satisfaction/Dockerfile.sat05", "apps/satisfaction/requirements.txt",
                     "apps/satisfaction/requirements-sat03.txt", "apps/satisfaction/requirements-sat05.txt",
                     "apps/satisfaction/sat05_upload.py", "apps/satisfaction/sat05_transfer.py",
                     "apps/satisfaction/sat05_worker.py", "apps/satisfaction/satisfaction_domain/"),
    "kong": ("infra/local/docker/kong.Dockerfile", "infra/local/config/kong"),
}
# Receita da compilação em contêiner. O frontend instalado antes dela não foi compilado por ela.
WEB_RECIPE = ("infra/c30/web.Dockerfile", "infra/c30/web.Dockerfile.dockerignore")
FRONTEND = ("apps/web/", "package.json", "package-lock.json", "scripts/verify-build.mjs", *WEB_RECIPE)
# Operação no host: não recriam contêiner, mas passam a valer com o novo `current`.
TOOLING = ("infra/c30/c30.py", "infra/c30/update.py", "infra/c30/migration_guard.py", "infra/c30/compose.yaml",
           "infra/local/local-dev.py", "infra/local/sat05_notebook.py", "infra/local/sat05_runtime_proof.py")
MANUAL = {
    "infra/local/docker/postgres.Dockerfile": "imagem do banco",
    "infra/local/config/roles.sql": "imagem do banco",
    "infra/c30/db-init/": "inicialização do banco",
    "infra/local/config/pg_hba.sat05.conf": "pg_hba.conf, copiado somente na instalação",
    "infra/c30/privileged/": "ACL privilegiada do SAT-05",
}
NOTICES = {"infra/c30/systemd/": "Reinstalar as unidades systemd manualmente.",
           "infra/c30/Caddyfile.example": "Conferir e ajustar o Caddyfile manualmente."}


def git(*args, root=None):
    root = root or ROOT
    return c30.run(["git", "-c", f"safe.directory={root}", "-C", str(root), *args])


def is_ancestor(older, newer):
    try:
        git("merge-base", "--is-ancestor", older, newer)
    except c30.Refused:
        return False
    return True


class Interrupted(BaseException):
    pass


def interrupted(number, _frame):
    """Queda do terminal ou encerramento pedido: passar pelo tratamento de falha em vez de morrer no meio."""
    for each in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(each, signal.SIG_IGN)  # A limpeza não pode ser interrompida por um segundo sinal.
    if number == signal.SIGHUP:
        sys.stdout = sys.stderr = open(os.devnull, "w")  # Escrever no terminal perdido abortaria a limpeza.
    raise Interrupted(f"sinal {number}")


def check_target(sha):
    if not re.fullmatch(r"[a-f0-9]{40}", sha):
        c30.refuse("informe o SHA completo, com 40 caracteres.")
    head = c30.release()
    if head.endswith("-dirty"):
        c30.refuse("o checkout da versão pretendida tem alterações locais.")
    if head != sha:
        c30.refuse("o SHA informado não é o deste checkout.")
    try:
        integrated = git("rev-list", "--first-parent", "origin/main").split()
    except c30.Refused:
        c30.refuse("o checkout não tem origin/main para comprovar a integração.")
    if sha not in integrated:
        c30.refuse("o SHA não é um estado integrado da main.")
    # Arquivos fora do Git, ignorados inclusive, podem entrar numa imagem ou virar migration pendente.
    if git("status", "--porcelain", "--untracked-files=all", "--ignored", "--", "apps", "infra", "supabase",
           "scripts"):
        c30.refuse("o checkout tem arquivos não rastreados ou ignorados. Usar um clone limpo.")


def changed(older, newer):
    if not is_ancestor(older, newer):
        c30.refuse(f"a versão pretendida não descende da implantada ({older[:12]}). Downgrade é pelo rollback.")
    return git("diff", "--name-only", "--no-renames", older, newer).splitlines()


def under(paths, prefixes):
    return [path for path in paths if path.startswith(tuple(prefixes))]


def frontend_changed(published, sha):
    """Há mudança a publicar? A receita introduzida depois do frontend publicado vale desde a introdução."""
    paths = under(changed(published, sha), FRONTEND)
    for path in under(paths, WEB_RECIPE):
        if path not in WEB_RECIPE or git("ls-tree", published, "--", path):
            continue
        introduced = git("log", "--first-parent", "--diff-filter=A", "--format=%H", f"{published}..{sha}",
                         "--", path).split()[-1]
        if git("ls-tree", introduced, "--", path) == git("ls-tree", sha, "--", path):
            paths.remove(path)
    return bool(paths)


def definitions(values, root, tag):
    """Compose resolvido de um checkout. Contém segredos: comparar, nunca exibir."""
    text = c30.compose(values, "config", "--format", "json", capture=True, here=root / "infra/c30",
                       release_tag=tag)
    return json.loads(text.replace(str(root), "@"))


def backend_changes(values, paths, old_root, tag):
    """(serviços a recriar, imagens a construir, impedimentos)."""
    old, new = definitions(values, old_root, tag), definitions(values, ROOT, tag)
    blockers = [f"{part} do Compose mudaram." for part in ("networks", "volumes", "secrets")
                if old.get(part) != new.get(part)]
    if set(old["services"]) != set(new["services"]) or set(new["services"]) != set(SERVICES):
        return [], [], [*blockers, "serviços adicionados ou removidos."]
    services = {name for name in SERVICES if old["services"][name] != new["services"][name]}
    if "db" in services:
        blockers.append("definição do banco mudou.")
    for name in ("auth", "storage"):
        if old["services"][name].get("image") != new["services"][name].get("image"):
            blockers.append(f"imagem de {name} mudou: ela migra o schema ao iniciar e exige backup restaurável.")
    build = []
    for image, prefixes in INPUTS.items():
        if under(paths, prefixes):
            build.append(image)
            services.update(c30.SATISFACTION if image == "satisfaction" else (image,))
    for prefix, label in MANUAL.items():
        if under(paths, [prefix]):
            blockers.append(f"mudança em {label} exige janela própria.")
    return [name for name in SERVICES if name in services], build, blockers


def read_json(path):
    return json.loads(path.read_text()) if path.exists() else None


def record(event, **details):
    """Histórico sem segredos: versões, nomes de serviços e migrations, fase e resultado."""
    line = {"at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "event": event, **details}
    with (c30.STATE / LOG).open("a") as stream:
        stream.write(json.dumps(line) + "\n")


def save(journal):
    """Só o backend precisa bloquear a retomada: a troca do frontend é atômica e independente dela."""
    if journal["backend"]:
        c30.atomic_private(c30.STATE / c30.UPDATE_JOURNAL, json.dumps(journal))


def start_database(values):
    """Após reinício com atualização pendente a retomada está bloqueada: subir só o banco, sem recriar."""
    if (c30.STATE / c30.UPDATE_JOURNAL).exists():
        c30.check_mount(values)
        c30.up(values, "db", extra=("--no-recreate",))


def provisioned(values):
    return (Path(values["C30_CONFIG_DIR"]) / "workers.json").exists()


def expected(values):
    return SERVICES if provisioned(values) else c30.BASE


def unhealthy(values):
    lines = c30.docker("ps", "-a", "--filter", "label=com.docker.compose.project=" + values["C30_PROJECT"],
                       "--format", '{{.Label "com.docker.compose.service"}}|{{.State}}|{{.Status}}').splitlines()
    found = {name: state == "running" and not re.search(r"unhealthy|starting", status)
             for name, state, status in (line.split("|") for line in lines)}
    return [name for name in expected(values) if not found.get(name)]


def version_of(name):
    return name.split("_", 1)[0]


def ledger_state(values):
    """(versões no ledger, {arquivo: hash registrado})."""
    ledger = c30.local_dev["LEDGER"]
    applied = c30.sql(values, f"select version from {ledger} order by version;").splitlines()
    hashes = dict(line.split("|") for line in c30.sql(
        values, "select version, sha256 from infra_control.migrations", user="supabase_admin").splitlines())
    return applied, hashes


def pending_files(values):
    c30.check_marker(values)
    return c30.pending_migrations(c30.migration_files(), *ledger_state(values))


def repair_ledger(values, journal):
    """Completa o hash quando a execução morreu entre o commit da migration e o registro.

    Só para arquivo autorizado no registro pendente e idêntico ao do SHA que o aplicou.
    """
    if not journal["migrations"]:
        return
    applied, hashes = ledger_state(values)
    for name in journal["migrations"]:
        if version_of(name) not in applied or name in hashes:
            continue
        path = f"supabase/migrations/{name}"
        if git("rev-parse", f"{journal['to']}:{path}") != git("rev-parse", f"HEAD:{path}"):
            c30.refuse(f"{name} foi aplicada sem registro de conteúdo e difere neste checkout. "
                       "Usar o checkout do SHA pendente.")
        digest = hashlib.sha256((ROOT / path).read_bytes()).hexdigest()
        c30.sql(values, f"insert into infra_control.migrations values ('{name}','{digest}');",
                user="supabase_admin")
        record("ledger completado", migration=name, target=journal["to"])


def worker_name(values):
    return f"{values['C30_PROJECT']}-satisfaction-worker-1"


def worker_state(values):
    return c30.docker("ps", "-a", "--filter", f"name=^{worker_name(values)}$", "--format", "{{.State}}")


def recover(values, journal):
    """Antes de concluir ou desfazer um registro pendente, conferir o que a execução anterior deixou."""
    c30.check_marker(values)
    if c30.sql(values, """select count(*) from pg_stat_activity where application_name='psql'
                          and state<>'idle' and pid<>pg_backend_pid()""", user="supabase_admin") != "0":
        c30.refuse("há comando SQL ainda em execução no banco. Aguardar o término e repetir.")
    if worker_state(values) == "paused":  # Sobra de uma execução morta no meio da conferência.
        c30.docker("unpause", worker_name(values))
    repair_ledger(values, journal)


def guarded(root):
    """A retomada desta versão respeita o registro de atualização pendente?"""
    return "UPDATE_JOURNAL" in (root / "infra/c30/c30.py").read_text()


def docker_root():
    return c30.docker("info", "-f", "{{.DockerRootDir}}")


def make_plan(values, sha, app):
    """Somente leitura."""
    check_target(sha)
    c30.check_mount(values)
    journal = read_json(c30.STATE / c30.UPDATE_JOURNAL)
    if journal and journal["to"] != sha and not is_ancestor(journal["to"], sha):
        c30.refuse(f"há atualização pendente para {journal['to'][:12]}. Concluí-la, corrigir com um SHA "
                   "que descenda dela ou executar rollback.")
    if (c30.STATE / "thaw.json").exists():
        c30.refuse("há captura de backup pendente.")
    if values["C30_PROJECT"] == "gaucha-c30" and ROOT != app / "releases" / sha:
        c30.refuse(f"execute a partir de {app / 'releases' / sha}.")
    current, web = app / "current", app / "web/current"
    if not current.is_symlink():
        c30.refuse(f"{current} deve ser o link da versão implantada.")
    if journal:
        deployed, old_root, web_from = journal["from"], Path(journal["current_from"]), journal["web_from"]
    else:
        deployed, old_root = values["C30_RELEASE"], current.resolve()
        if git("rev-parse", "HEAD", root=old_root) != deployed:
            c30.refuse("o link current e o C30_RELEASE apontam para versões diferentes.")
        web_from = os.readlink(web) if web.is_symlink() else None
    # Diretório sem SHA no nome: vale o SHA registrado para ele. Sem registro, nenhum frontend posterior
    # à instalação foi publicado, e ele corresponde ao backend.
    web_name = Path(web_from).name if web_from else ""
    if re.fullmatch(r"[a-f0-9]{40}", web_name):
        web_deployed = web_name
    else:
        web_deployed = (read_json(c30.STATE / WEB) or {}).get(web_from, deployed)

    paths = changed(deployed, sha)
    services, build, blockers = backend_changes(values, paths, old_root, sha)
    blockers += c30.unreadable()
    frontend = frontend_changed(web_deployed, sha)
    files = pending_files(values)
    kinds = migration_guard.classify(files)
    backend = bool(services or files or under(paths, TOOLING))
    for file in files:
        kind, reasons = kinds[file.name]
        if kind == migration_guard.BLOCKED:
            blockers.append(f"migration {file.name} é ilegível para a ferramenta: " + " | ".join(reasons))
            continue
        try:
            if not migration_guard.single_transaction(file.read_text()):
                c30.refuse(f"{file.name} tem mais de uma transação ou não é envolvida por begin e commit.")
            c30.local_dev["migration_batch"](file, *file.stem.split("_", 1))
        except SystemExit as error:
            blockers.append(f"{error} Sem transação única não há aplicação segura.")
    if (services or build or files) and not guarded(old_root):
        blockers.append("a versão implantada não bloqueia a retomada durante uma atualização: adotar antes a "
                        "ferramenta, com um SHA que não recrie serviços, construa imagens nem traga migrations.")
    if frontend and not web_from:
        blockers.append(f"{web} não é um link: não há versão anterior para preservar.")
    if not journal:
        if backend and unhealthy(values):
            blockers.append("serviços fora do ar ou não saudáveis: " + ", ".join(unhealthy(values)))
        if backend and provisioned(values) and c30.sql(values, """select count(*) from satisfaction_control.consumers
                where enabled""", user="supabase_admin") == "0":
            blockers.append("o consumidor de Satisfação está revogado ou desabilitado.")
    for path in {docker_root(), str(app)}:
        if shutil.disk_usage(path).free < MINIMUM_FREE:
            blockers.append(f"menos de {MINIMUM_FREE // 1024 ** 3} GiB livres em {path}.")
    return {"from": deployed, "to": sha, "current_from": str(old_root), "web_from": web_from,
            "web_deployed": web_deployed, "frontend": frontend, "backend": backend, "services": services,
            "build": build, "migrations": {name: kind for name, (kind, _) in kinds.items()},
            "reasons": {name: reasons for name, (_, reasons) in kinds.items()},
            "last": read_json(c30.STATE / LAST), "web_link": os.readlink(web) if web.is_symlink() else None,
            "notices": [text for prefix, text in NOTICES.items() if under(paths, [prefix])],
            "blockers": blockers, "resume": journal}


def high_risk(migrations, sha):
    """Autorizações de alto risco exigidas: cada uma vale para um arquivo neste SHA."""
    return {f"{name}@{sha}" for name, kind in migrations.items() if kind == migration_guard.DESTRUCTIVE}


def show(plan):
    print(f"Backend implantado: {plan['from']}\nFrontend implantado: {plan['web_deployed']}"
          f"\nVersão pretendida:  {plan['to']}")
    if plan["resume"]:
        print(f"Atualização pendente, parada na fase: {plan['resume']['phase']}")
    print("Frontend: " + ("compilar e publicar" if plan["frontend"] else "sem mudança"))
    if plan["backend"]:
        print("Serviços recriados: " + (", ".join(plan["services"]) or "nenhum"))
        print("Imagens construídas: " + (", ".join(plan["build"]) or "nenhuma"))
    else:
        print("Backend, banco e worker: não serão tocados")
    for name, kind in plan["migrations"].items():
        print(f"Migration pendente ({kind}): {name}")
        if kind == migration_guard.ADDITIVE:
            print(f"  Exige --migration {name}. O rollback volta o código; o schema permanece.")
        elif kind == migration_guard.FORWARD:
            print("  COMPATIBILIDADE COM A VERSÃO ANTERIOR NÃO GARANTIDA: depois de aplicada não há rollback "
                  f"de código.\n  Exige --migration {name} e a decisão específica --sem-retorno {name}.")
        elif kind == migration_guard.DESTRUCTIVE:
            bound = f"{name}@{plan['to']}"
            print("  ALTO RISCO: remove ou reescreve dados. Sem rollback de código. NÃO HÁ BACKUP RESTAURÁVEL "
                  "COMPROVADO: o que for perdido não é recuperado.\n  Revisar cada comando abaixo e os dados e "
                  f"objetos afetados.\n  Exige --migration {name} --sem-retorno {name} --destrutiva {bound} "
                  f"--sem-backup {bound}")
        for reason in plan["reasons"][name]:
            print(f"  motivo: {reason}")
    for notice in plan["notices"]:
        print("ATENÇÃO: " + notice)
    for blocker in plan["blockers"]:
        print("IMPEDIMENTO: " + blocker)
    if not (plan["frontend"] or plan["backend"]):
        print("Nada a atualizar.")


def point(link, target):
    """Troca atômica do link: quem lê vê a versão anterior ou a nova."""
    temporary = link.with_name(link.name + ".novo")
    temporary.unlink(missing_ok=True)
    temporary.symlink_to(target)
    os.replace(temporary, link)


def build_web(values, sha, app):
    releases = app / "web/releases"
    final = releases / sha
    if (final / "index.html").is_file():
        return final
    if final.exists():
        c30.refuse(f"{final} existe sem index.html.")
    public = {"VITE_SUPABASE_URL": values["C30_ORIGIN"], "VITE_SUPABASE_PUBLISHABLE_KEY": values["ANON_KEY"],
              "VITE_GG_IDENTITY_ENABLED": "true"}
    tag = f"{values['C30_PROJECT']}/web:{sha}"
    arguments = [item for key, value in public.items() for item in ("--build-arg", f"{key}={value}")]
    c30.docker("build", "-q", "-f", str(HERE / "web.Dockerfile"), *arguments, "-t", tag, str(ROOT),
               timeout=1800)
    container = c30.docker("create", tag)
    staging = Path(tempfile.mkdtemp(prefix=".novo-", dir=releases))
    try:
        c30.docker("cp", f"{container}:/src/apps/web/dist/.", str(staging))
        if not (staging / "index.html").is_file():
            c30.refuse("a compilação não produziu index.html.")
        for path in (staging, *staging.rglob("*")):  # O Caddy lê com usuário próprio.
            path.chmod(0o755 if path.is_dir() else 0o644)
        staging.rename(final)
    finally:
        shutil.rmtree(staging, ignore_errors=True)
        c30.docker("rm", container)
        c30.docker("image", "rm", tag)
    return final


def prepare_images(values, plan):
    """Antes de qualquer interrupção. Imagem sem mudança recebe o nome da nova versão."""
    for image, service in BUILT.items():
        if image in plan["build"]:
            c30.compose(values, "build", service, release_tag=plan["to"])
        else:
            c30.docker("tag", f"gaucha-c30/{image}:{plan['from']}", f"gaucha-c30/{image}:{plan['to']}")
    if "rest" in plan["services"]:
        c30.compose(values, "pull", "rest", release_tag=plan["to"])


def quiesce_worker(values, wait=900):
    """Para o worker somente sem trabalho em andamento. A pausa impede nova aquisição entre conferir e parar."""
    state = worker_state(values)
    if state == "paused":
        c30.docker("unpause", worker_name(values))
    elif state != "running":
        return
    deadline = time.monotonic() + wait
    while True:
        stopped = False
        try:
            c30.docker("pause", worker_name(values))
            time.sleep(1)  # O que já saiu do contêiner chega ao banco.
            # Duas consultas, nesta ordem: conexão ociosa garante que a aquisição já confirmou e é visível.
            busy = c30.sql(values, f"""select count(*) from pg_stat_activity
                where usename='{c30.WORKER_ROLE}' and state<>'idle'""", user="supabase_admin") != "0"
            busy = busy or c30.sql(values, """select count(*) from satisfaction_control.attempts
                where state='leased' and expires_at > clock_timestamp()""", user="supabase_admin") != "0"
            if not busy:
                c30.docker("kill", worker_name(values))
                stopped = True
                return
        finally:
            if not stopped:
                with contextlib.suppress(c30.Refused):  # A pausa pode não ter chegado a ocorrer.
                    c30.docker("unpause", worker_name(values))
        if time.monotonic() > deadline:
            c30.refuse("há PDF em processamento. O worker não foi interrompido; repetir depois.")
        print("Aguardando o PDF em processamento terminar.", flush=True)
        time.sleep(10)


def probe(values, service, host):
    """Serviço sem healthcheck: confirmar que aceita conexões."""
    for attempt in range(30):
        try:
            c30.docker("exec", f"{values['C30_PROJECT']}-{service}-1", "python", "-B", "-c",
                       "import socket,sys; socket.create_connection((sys.argv[1], 8080), 3).close()", host)
            return
        except c30.Refused:
            if attempt == 29:
                c30.refuse(f"{service} não aceita conexões após a atualização.")
            time.sleep(1)


def nothing_changed(values, phase):
    """Só cancela quem não alterou configuração, serviços, banco nem parou o worker."""
    if phase == "início":
        return True
    if phase != "worker":
        return False
    try:
        return worker_state(values) == "running"
    except (Exception, c30.Refused):  # Sem conseguir conferir, manter o registro.
        return False


def check_health(values, services):
    failed = unhealthy(values)
    if failed:
        c30.refuse("serviços não saudáveis após a atualização: " + ", ".join(failed))
    connection = HTTPConnection("127.0.0.1", int(values["C30_API_PORT"]), timeout=15)
    try:
        connection.request("GET", "/auth/v1/health")
        status = connection.getresponse().status
    finally:
        connection.close()
    if status >= 500:
        c30.refuse(f"o gateway respondeu HTTP {status}.")
    if not provisioned(values):
        return
    for service, host in (("satisfaction-upload", "127.0.0.1"),
                          ("satisfaction-transfer", values["C30_SAT_PREFIX"] + ".3")):
        if service in services:
            probe(values, service, host)
    if services:
        time.sleep(10)  # Sem reinício automático: o que cair logo após subir aparece aqui.
        failed = unhealthy(values)
        if failed:
            c30.refuse("serviços caíram após a atualização: " + ", ".join(failed))


def switch_backend(values, sha, services, root, journal):
    """Recria somente os serviços afetados e retoma o worker. O link current é de quem chama."""
    here = root / "infra/c30"
    # Registrar antes de mudar a configuração: a partir daqui uma falha não é cancelamento.
    journal["phase"] = "configuração"
    save(journal)
    values["C30_RELEASE"] = sha
    c30.write_env(Path(values["C30_CONFIG_DIR"]), values)
    selected = [name for name in services if provisioned(values) or name not in c30.SATISFACTION]
    # Sem efeito com tudo no ar. Após um reinício, sobe o que não muda antes de recriar o restante.
    c30.up(values, *(name for name in c30.BASE if name not in selected), extra=("--no-recreate",), here=here)
    if selected:
        journal["phase"], journal["touched"] = "serviços", True
        save(journal)
        c30.up(values, *selected, extra=("--no-deps", "--force-recreate"), here=here)
    journal["phase"] = "retomada"
    save(journal)
    c30.resume(values, here=here)
    check_health(values, selected)


def apply(values, sha, authorized, app=APP, no_return=(), destructive=(), no_backup=()):
    check_target(sha)
    with c30.writers_lock():
        start_database(values)
        pending = read_json(c30.STATE / c30.UPDATE_JOURNAL)
        if pending and (pending["to"] == sha or is_ancestor(pending["to"], sha)):
            recover(values, pending)
    plan = make_plan(values, sha, app)
    show(plan)
    if plan["blockers"]:
        c30.refuse("atualização recusada. Nada foi alterado.")
    forward = {name for name, kind in plan["migrations"].items() if kind != migration_guard.ADDITIVE}
    risky = high_risk(plan["migrations"], sha)
    for flag, required, given in (("--migration", set(plan["migrations"]), set(authorized)),
                                  ("--sem-retorno", forward, set(no_return)),
                                  ("--destrutiva", risky, set(destructive)),
                                  ("--sem-backup", risky, set(no_backup))):
        if not required <= given or (not plan["resume"] and given != required):
            c30.refuse(f"informe {flag} exatamente para: {', '.join(sorted(required)) or 'nenhum arquivo'}. "
                       "Nada foi alterado.")
    if not (plan["frontend"] or plan["backend"] or plan["resume"]):
        return
    web = build_web(values, sha, app) if plan["frontend"] else None
    if plan["backend"]:
        prepare_images(values, plan)
    with c30.writers_lock():
        if (c30.STATE / "thaw.json").exists():
            c30.refuse("há captura de backup pendente.")
        previous = plan["resume"] or {}
        web_link = app / "web/current"
        if (read_json(c30.STATE / c30.UPDATE_JOURNAL) != plan["resume"]
                or read_json(c30.STATE / LAST) != plan["last"]
                or (os.readlink(web_link) if web_link.is_symlink() else None) != plan["web_link"]
                or (not previous and c30.read_env(Path(values["C30_CONFIG_DIR"]))["C30_RELEASE"] != plan["from"])):
            c30.refuse("outra atualização ocorreu depois do plano. Nada foi alterado.")
        journal = {key: plan[key] for key in ("from", "to", "current_from", "web_from", "frontend", "backend")}
        journal["services"] = sorted({*plan["services"], *previous.get("services", [])}, key=SERVICES.index)
        journal["migrations"] = {**previous.get("migrations", {}), **plan["migrations"]}
        journal["frontend"] = plan["frontend"] or previous.get("frontend", False)
        journal["backend"] = plan["backend"] or previous.get("backend", False)
        journal["touched"] = previous.get("touched", False)
        journal["phase"] = "início"
        # Antes de o C30_RELEASE mudar: depois disso ele já não diz qual frontend está publicado.
        if plan["web_from"] and Path(plan["web_from"]).name != plan["web_deployed"]:
            c30.atomic_private(c30.STATE / WEB, json.dumps({plan["web_from"]: plan["web_deployed"]}))
        save(journal)
        if risky:
            record("alto risco aceito sem backup restaurável", target=sha, migrations=sorted(risky))
        try:
            if journal["backend"]:
                # A partir daqui a retomada automática usa o c30.py novo, que respeita o registro pendente.
                point(app / "current", ROOT)
                if provisioned(values) and set(journal["services"]) & set(c30.SATISFACTION):
                    journal["phase"] = "worker"
                    save(journal)
                    quiesce_worker(values)
                if plan["migrations"]:
                    journal["phase"] = "migrations"
                    save(journal)
                    c30.migrate(values)
                switch_backend(values, sha, journal["services"], ROOT, journal)
            if web:
                journal["phase"] = "frontend"
                save(journal)
                point(app / "web/current", web)
        except BaseException:
            record("falha", origin=journal["from"], target=sha, phase=journal["phase"])
            if not previous and nothing_changed(values, journal["phase"]):
                point(app / "current", journal["current_from"])
                (c30.STATE / c30.UPDATE_JOURNAL).unlink(missing_ok=True)
                print("Atualização cancelada: configuração, serviços e banco não foram alterados.", file=sys.stderr)
                raise
            if not journal["backend"]:
                raise
            print(f"ATUALIZAÇÃO INCOMPLETA na fase '{journal['phase']}'. A retomada automática está bloqueada. "
                  "Corrigir a causa e repetir apply, ou executar rollback.", file=sys.stderr)
            raise
        journal["phase"] = "concluída"
        c30.atomic_private(c30.STATE / LAST, json.dumps(journal))
        (c30.STATE / c30.UPDATE_JOURNAL).unlink(missing_ok=True)
        record("concluída", origin=journal["from"], target=sha, services=journal["services"],
               migrations=journal["migrations"], frontend=journal["frontend"])
    print("Atualização concluída e verificada.")


def rollback(values, app=APP):
    """Volta o código da última atualização, concluída ou interrompida. Schema e dados não voltam."""
    with c30.writers_lock():
        if (c30.STATE / "thaw.json").exists():
            c30.refuse("há captura de backup pendente.")
        pending = read_json(c30.STATE / c30.UPDATE_JOURNAL)
        journal = pending or read_json(c30.STATE / LAST)
        if not journal:
            c30.refuse("não há atualização registrada para desfazer.")
        sha, old_root = journal["from"], Path(journal["current_from"])
        # Numa atualização que não chegou a recriar serviços, não há o que recriar na volta.
        services = journal["services"] if journal.get("touched", True) else []
        if journal["backend"]:
            start_database(values)
            if pending:
                if c30.release() != journal["to"] and journal["migrations"]:
                    c30.refuse(f"execute o rollback a partir do checkout limpo de {journal['to'][:12]}.")
                recover(values, journal)
            else:
                c30.check_marker(values)
            # Vale o que o ledger registra, não o que foi planejado.
            applied = ledger_state(values)[0] if journal["migrations"] else []
            forward = [name for name, kind in journal["migrations"].items()
                       if kind != migration_guard.ADDITIVE and version_of(name) in applied]
            if forward:
                c30.refuse("o código anterior não é comprovadamente compatível com " + ", ".join(forward)
                           + ", já aplicada. Corrigir adiante, com um SHA descendente.")
            if git("rev-parse", "HEAD", root=old_root) != sha:
                c30.refuse("o checkout da versão anterior não está disponível.")
            for image in BUILT:
                c30.docker("image", "inspect", "-f", "{{.Id}}", f"gaucha-c30/{image}:{sha}")
        journal["phase"] = "rollback"
        save(journal)
        if journal["backend"] and provisioned(values) and set(services) & set(c30.SATISFACTION):
            try:
                quiesce_worker(values)
            except c30.Refused:  # Nada mudou: devolver o registro ao estado anterior.
                if pending:
                    save(pending)
                else:
                    (c30.STATE / c30.UPDATE_JOURNAL).unlink()
                raise
        try:
            if journal["web_from"]:
                point(app / "web/current", journal["web_from"])
            if journal["backend"]:
                switch_backend(values, sha, services, old_root, journal)
                # Só agora: até aqui current aponta para uma versão que respeita o registro pendente.
                point(app / "current", old_root)
        except BaseException:
            record("falha no rollback", origin=journal["to"], target=sha, phase=journal["phase"])
            print("ROLLBACK INCOMPLETO. A retomada automática segue bloqueada. Repetir rollback ou "
                  "levar ao mantenedor. Não apagar nem recriar o banco.", file=sys.stderr)
            raise
        (c30.STATE / LAST).unlink(missing_ok=True)  # Retorno de um nível só.
        (c30.STATE / c30.UPDATE_JOURNAL).unlink(missing_ok=True)
        record("rollback", origin=journal["to"], target=sha)
    print(f"Código de volta a {sha}. Schema, banco, objetos e contas preservados.")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, default=c30.CONFIG)
    commands = parser.add_subparsers(dest="command", required=True)
    for name, text in (("plan", "mostrar o que mudaria, sem alterar nada"), ("apply", "atualizar")):
        command = commands.add_parser(name, help=text)
        command.add_argument("--sha", required=True, help="SHA integrado e aprovado")
        if name == "apply":
            command.add_argument("--migration", action="append", default=[], help="autorizar esta migration")
            command.add_argument("--sem-retorno", action="append", default=[],
                                 help="aceitar que, após esta migration, não há rollback de código")
            command.add_argument("--destrutiva", action="append", default=[], metavar="ARQUIVO@SHA",
                                 help="autorizar o alto risco desta migration destrutiva neste SHA")
            command.add_argument("--sem-backup", action="append", default=[], metavar="ARQUIVO@SHA",
                                 help="aceitar que os dados perdidos por ela não podem ser recuperados")
    commands.add_parser("rollback", help="voltar o código da última atualização")
    args = parser.parse_args(argv)
    c30.clean_process()
    values = c30.settings(args.config.resolve())
    if args.command != "plan":
        for number in (signal.SIGTERM, signal.SIGHUP):
            signal.signal(number, interrupted)
    if args.command == "plan":
        plan = make_plan(values, args.sha, APP)
        show(plan)
        if plan["blockers"]:
            c30.refuse("há impedimentos.")
    elif args.command == "apply":
        apply(values, args.sha, args.migration, no_return=args.sem_retorno, destructive=args.destrutiva,
              no_backup=args.sem_backup)
    else:
        rollback(values)


if __name__ == "__main__":
    main()
