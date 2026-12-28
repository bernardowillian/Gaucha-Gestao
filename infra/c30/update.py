#!/usr/bin/env python3
"""Atualização incremental da C30. Ver docs/operations/C30_INSTALLATION.md#atualização-incremental.

Executar a partir do checkout da versão pretendida. `plan` somente lê; `apply` atualiza apenas o que
mudou; `rollback` volta o código, nunca o schema, o banco ou os objetos.
"""
import argparse
import json
import os
import re
import shutil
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
FRONTEND = ("apps/web/", "package.json", "package-lock.json", "scripts/verify-build.mjs",
            "infra/c30/web.Dockerfile")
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


def changed(older, newer):
    if not is_ancestor(older, newer):
        c30.refuse(f"a versão pretendida não descende da implantada ({older[:12]}). Downgrade é pelo rollback.")
    return git("diff", "--name-only", "--no-renames", older, newer).splitlines()


def under(paths, prefixes):
    return [path for path in paths if path.startswith(tuple(prefixes))]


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


def pending_files(values):
    c30.check_marker(values)
    ledger = c30.local_dev["LEDGER"]
    applied = c30.sql(values, f"select version from {ledger} order by version;").splitlines()
    hashes = dict(line.split("|") for line in c30.sql(
        values, "select version, sha256 from infra_control.migrations", user="supabase_admin").splitlines())
    return c30.pending_migrations(c30.migration_files(), applied, hashes)


def docker_root():
    return c30.docker("info", "-f", "{{.DockerRootDir}}")


def make_plan(values, sha, app):
    """Somente leitura."""
    check_target(sha)
    c30.check_mount(values)
    journal = read_json(c30.STATE / c30.UPDATE_JOURNAL)
    if journal and journal["to"] != sha:
        c30.refuse(f"há atualização pendente para {journal['to'][:12]}. Concluí-la ou executar rollback.")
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
    # Diretório de instalação sem SHA no nome corresponde ao backend: nenhum frontend posterior foi publicado.
    web_name = Path(web_from).name if web_from else ""
    web_deployed = web_name if re.fullmatch(r"[a-f0-9]{40}", web_name) else deployed

    paths = changed(deployed, sha)
    services, build, blockers = backend_changes(values, paths, old_root, sha)
    blockers += c30.unreadable()
    frontend = bool(under(changed(web_deployed, sha), FRONTEND))
    files = pending_files(values)
    kinds = migration_guard.classify(files)
    backend = bool(services or files or under(paths, TOOLING))
    for name, (kind, reasons) in kinds.items():
        if kind == migration_guard.RISK:
            blockers.append(f"migration {name} é de risco sem backup restaurável: " + " | ".join(reasons))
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
            "notices": [text for prefix, text in NOTICES.items() if under(paths, [prefix])],
            "blockers": blockers, "resume": journal}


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
    """Para o worker somente sem trabalho em andamento. A pausa impede uma aquisição entre conferir e parar."""
    name = f"{values['C30_PROJECT']}-satisfaction-worker-1"
    state = c30.docker("ps", "-a", "--filter", f"name=^{name}$", "--format", "{{.State}}")
    if state == "paused":  # Sobra de uma execução morta no meio da conferência.
        c30.docker("unpause", name)
    elif state != "running":
        return
    deadline = time.monotonic() + wait
    while True:
        c30.docker("pause", name)
        stopped = False
        try:
            time.sleep(1)  # Uma aquisição já enviada ao banco termina antes da consulta.
            busy = c30.sql(values, """select count(*) from satisfaction_control.attempts
                where state='leased' and expires_at > clock_timestamp()""", user="supabase_admin")
            if busy == "0":
                c30.docker("kill", name)
                stopped = True
                return
        finally:
            if not stopped:
                c30.docker("unpause", name)
        if time.monotonic() > deadline:
            c30.refuse("há PDF em processamento. Nada foi interrompido; repetir depois.")
        print("Aguardando o PDF em processamento terminar.", flush=True)
        time.sleep(10)


def check_health(values):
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


def switch_backend(values, sha, services, root, journal, app):
    """Aponta a versão, recria somente os serviços afetados e retoma o worker."""
    here = root / "infra/c30"
    point(app / "current", root)
    values["C30_RELEASE"] = sha
    c30.write_env(Path(values["C30_CONFIG_DIR"]), values)
    selected = [name for name in services if provisioned(values) or name not in c30.SATISFACTION]
    # Sem efeito com tudo no ar. Após um reinício, sobe o que não muda antes de recriar o restante.
    c30.up(values, *(name for name in c30.BASE if name not in selected), extra=("--no-recreate",), here=here)
    if selected:
        journal["phase"] = "serviços"
        save(journal)
        c30.up(values, *selected, extra=("--no-deps", "--force-recreate"), here=here)
    journal["phase"] = "retomada"
    save(journal)
    c30.resume(values, here=here)
    check_health(values)


def apply(values, sha, authorized, app=APP):
    check_target(sha)
    with c30.writers_lock():
        start_database(values)
    plan = make_plan(values, sha, app)
    show(plan)
    if plan["blockers"]:
        c30.refuse("atualização recusada. Nada foi alterado.")
    if not set(plan["migrations"]) <= set(authorized) or (
            not plan["resume"] and set(authorized) != set(plan["migrations"])):
        c30.refuse("autorize exatamente as migrations pendentes, com --migration ARQUIVO. Nada foi alterado.")
    if not (plan["frontend"] or plan["backend"] or plan["resume"]):
        return
    web = build_web(values, sha, app) if plan["frontend"] else None
    if plan["backend"]:
        prepare_images(values, plan)
    with c30.writers_lock():
        if (c30.STATE / "thaw.json").exists():
            c30.refuse("há captura de backup pendente.")
        previous = plan["resume"] or {}
        if read_json(c30.STATE / c30.UPDATE_JOURNAL) != plan["resume"] or (not previous and c30.read_env(
                Path(values["C30_CONFIG_DIR"]))["C30_RELEASE"] != plan["from"]):
            c30.refuse("outra atualização ocorreu depois do plano. Nada foi alterado.")
        journal = {key: plan[key] for key in ("from", "to", "current_from", "web_from", "frontend", "backend")}
        journal["services"] = sorted({*plan["services"], *previous.get("services", [])}, key=SERVICES.index)
        journal["migrations"] = {**previous.get("migrations", {}), **plan["migrations"]}
        journal["frontend"] = plan["frontend"] or previous.get("frontend", False)
        journal["backend"] = plan["backend"] or previous.get("backend", False)
        journal["phase"] = "início"
        save(journal)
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
                switch_backend(values, sha, journal["services"], ROOT, journal, app)
            if web:
                journal["phase"] = "frontend"
                save(journal)
                point(app / "web/current", web)
        except BaseException:
            record("falha", origin=journal["from"], target=sha, phase=journal["phase"])
            if not previous and journal["phase"] in ("início", "worker"):
                point(app / "current", journal["current_from"])
                (c30.STATE / c30.UPDATE_JOURNAL).unlink(missing_ok=True)
                print("Atualização cancelada antes de qualquer alteração.", file=sys.stderr)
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
        journal = read_json(c30.STATE / c30.UPDATE_JOURNAL) or read_json(c30.STATE / LAST)
        if not journal:
            c30.refuse("não há atualização registrada para desfazer.")
        forward = [name for name, kind in journal["migrations"].items() if kind != migration_guard.ADDITIVE]
        if forward:
            c30.refuse("o código anterior não é comprovadamente compatível com " + ", ".join(forward)
                       + ". Corrigir adiante.")
        sha, old_root = journal["from"], Path(journal["current_from"])
        if journal["backend"]:
            start_database(values)
            c30.check_marker(values)
            if git("rev-parse", "HEAD", root=old_root) != sha:
                c30.refuse("o checkout da versão anterior não está disponível.")
            for image in BUILT:
                c30.docker("image", "inspect", "-f", "{{.Id}}", f"gaucha-c30/{image}:{sha}")
        journal["phase"] = "rollback"
        save(journal)
        try:
            if journal["web_from"]:
                point(app / "web/current", journal["web_from"])
            if journal["backend"]:
                if provisioned(values) and set(journal["services"]) & set(c30.SATISFACTION):
                    quiesce_worker(values)
                switch_backend(values, sha, journal["services"], old_root, journal, app)
        except BaseException:
            record("falha no rollback", origin=journal["to"], target=sha, phase=journal["phase"])
            print("ROLLBACK INCOMPLETO. A retomada automática segue bloqueada. Repetir rollback ou "
                  "levar ao mantenedor. Não apagar nem recriar o banco.", file=sys.stderr)
            raise
        (c30.STATE / c30.UPDATE_JOURNAL).unlink(missing_ok=True)
        last = read_json(c30.STATE / LAST)
        if last and (last["from"], last["to"]) == (journal["from"], journal["to"]):
            (c30.STATE / LAST).unlink()  # Retorno de um nível só.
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
    commands.add_parser("rollback", help="voltar o código da última atualização")
    args = parser.parse_args(argv)
    c30.clean_process()
    values = c30.settings(args.config.resolve())
    if args.command == "plan":
        plan = make_plan(values, args.sha, APP)
        show(plan)
        if plan["blockers"]:
            c30.refuse("há impedimentos.")
    elif args.command == "apply":
        apply(values, args.sha, args.migration)
    else:
        rollback(values)


if __name__ == "__main__":
    main()
