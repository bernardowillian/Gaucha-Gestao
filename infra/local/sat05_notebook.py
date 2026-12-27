"""Retomada autorizada do SAT-05 no DEV pessoal. Não provisiona contas nem concede escopo."""
import fcntl
import json
import os
import subprocess
import sys
import time
from tempfile import NamedTemporaryFile
from pathlib import Path
from uuid import UUID

sys.path.insert(0, str(Path(__file__).resolve().parent))
from sat05_runtime_proof import sql, technical_session  # noqa: E402

PROJECT = "gaucha-gestao-local"
CONFIG = Path.home() / ".config/gaucha-gestao/sat05/workers.json"
WORKERS = {"worker": "satisfaction_consumer_local", "secondary": "satisfaction_consumer_secondary"}


def container(name):
    return f"{PROJECT}-satisfaction-{name}-1"


def docker(*args):
    return subprocess.run(["docker", *args], check=True, capture_output=True, timeout=30).stdout.decode().strip()


def started(name):
    return docker("inspect", "-f", "{{if .State.Running}}{{.State.StartedAt}}{{end}}", container(name))


def save(records):
    with NamedTemporaryFile(mode="w", dir=CONFIG.parent, delete=False) as stream:
        json.dump(records, stream)
        stream.flush()
        os.fsync(stream.fileno())
    Path(stream.name).replace(CONFIG)


def bind(name, record, records, transfer):
    user = UUID(record["user"])
    # Sem unidade no inventário somente o consumidor compartilhado é retomado.
    scope = f"unit_id='{UUID(record['unit'])}'" if "unit" in record else "all_units"
    generation = int(record["generation"])
    role = WORKERS[name]
    state = sql(PROJECT, f"""select enabled from satisfaction_control.consumers
        where user_id='{user}' and {scope} and sql_role='{role}'
        and generation={generation} and satisfaction_control.runtime_enabled()""")
    # O segundo processo compartilha a rede do primeiro. Recriá-la invalida ambos.
    def stamps():
        return [transfer, started(name)] + ([started("worker")] if name == "secondary" else [])

    if state == "t":
        if not record.get("pending") and started(name) and record.get("started") == stamps():
            return
        # Só retomar a geração autorizada. Uma revogação externa avança a geração.
        generation = int(sql(PROJECT, f"select satisfaction_control.disable_consumer('{user}',{generation})"))
        record.update(generation=generation, pending=True)
        save(records)
    elif state != "f" or not record.get("pending"):
        raise SystemExit("Consumidor revogado ou configuração divergente. Retomada bloqueada.")
    if sql(PROJECT, f"select satisfaction_control.drain_consumer('{user}',{generation})") != "t":
        raise SystemExit("Drenagem pendente.")
    if started(name):
        docker("stop", "-t", "5", container(name))
    docker("start", container(name))
    tokens, subject, session = technical_session(PROJECT, record["email"], record["password"])
    if UUID(subject) != user:
        raise SystemExit("Titular técnico divergente.")
    sql(PROJECT, f"select satisfaction_control.bind_consumer('{user}','{UUID(session)}',{generation})")
    with subprocess.Popen(["docker", "attach", "--sig-proxy=false", container(name)],
                          stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as channel:
        try:
            channel.stdin.write(tokens + b"\n")
            channel.stdin.flush()
            for _ in range(12):
                time.sleep(1)
                if sql(PROJECT, f"""select refreshed_at is not null from auth.sessions
                    where id='{UUID(session)}' and user_id='{user}'""") == "t":
                    break
            else:
                raise SystemExit("Worker sem confirmação de renovação.")
        finally:
            channel.kill()
    stamp = stamps()
    if not all(stamp) or started("transfer") != transfer:
        raise SystemExit("Runtime interrompido durante a retomada.")
    record.update(pending=False, started=stamp)
    save(records)
    print(f"SAT-05 {name} com sessão renovada.")


def main():
    os.umask(0o077)
    os.environ.pop("DOCKER_CONTEXT", None)
    os.environ["DOCKER_HOST"] = "unix:///var/run/docker.sock"
    lock = (CONFIG.parent / "restart.lock").open("a")
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    if CONFIG.is_symlink() or CONFIG.stat().st_uid != os.getuid() or CONFIG.stat().st_mode & 0o077:
        raise SystemExit("Inventário técnico deve ser privado.")
    records = json.loads(CONFIG.read_text())
    if len(records) != len(WORKERS) or sql(PROJECT, "select satisfaction_control.runtime_enabled()") != "t":
        raise SystemExit("Perfil SAT-05 indisponível.")
    for name in ("upload", "transfer"):
        if not started(name):
            docker("start", container(name))
    transfer = started("transfer")
    if not transfer:
        raise SystemExit("Transferência indisponível.")
    failures = []
    for name, record in zip(WORKERS, records, strict=True):
        try:
            bind(name, record, records, transfer)
        except (SystemExit, subprocess.SubprocessError, OSError, ValueError):
            failures.append(name)
    if failures:
        raise SystemExit("Falha na retomada SAT-05. Conferir geração, escopo e serviços de " + ", ".join(failures))


if __name__ == "__main__":
    main()
