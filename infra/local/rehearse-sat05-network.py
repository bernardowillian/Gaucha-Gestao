#!/usr/bin/env python3
"""Prova o isolamento e a jornada sintética SAT-05 no Compose descartável da CI."""

import json
import os
import re
import secrets
import subprocess
import sys
import time
from pathlib import Path
from uuid import uuid4

from ci_timing import end, group, step
from sat05_r01_proof import verify_r01
from sat05_runtime_proof import verify_runtime

HERE = Path(__file__).resolve().parent


def run(args, **options):
    return subprocess.run(args, check=True, text=True, **options)


def address(project, name):
    return run(["docker", "inspect", "--format", '{{range .NetworkSettings.Networks}}{{println .IPAddress}}{{end}}',
                f"{project}-{name}-1"], capture_output=True).stdout.split()


def probe(project, name, host, port, expected):
    command = ["docker", "exec", f"{project}-{name}-1", "python", "-B", "-c", """
import socket, sys
try:
    with socket.create_connection((sys.argv[1], int(sys.argv[2])), timeout=1):
        pass
except OSError:
    sys.exit(2)
""", host, str(port)]
    result = subprocess.run(command, capture_output=True)
    if result.returncode != (0 if expected else 2):
        raise SystemExit(f"SAT-05 rede: {name}, porta {port}, conectividade inesperada.")


@group("sat05")
def main():
    project = os.environ.get("GG_IDENTITY_CI_PROJECT", "")
    if (os.environ.get("CI") != "true" or os.environ.get("GITHUB_ACTIONS") != "true"
            or not re.fullmatch(r"gg-identity-ci-\d+-\d+", project)):
        raise SystemExit("Ensaio de rede permitido somente no Compose descartável da CI.")
    step("preparacao")
    temporary = Path(os.environ["RUNNER_TEMP"]).resolve(strict=True)
    credentials = temporary / "gg-identity-ci.env"
    runtime = temporary / "gg-identity-runtime-ci.env"
    passwords = {}
    technical_id = str(uuid4())
    technical_email = f"sat05-{technical_id}@example.test"
    os.environ["SAT05_CONSUMERS"] = json.dumps({technical_email: technical_id})
    for kind in ("ingest", "transfer", "worker"):
        name = f"sat05-{kind}.secret"
        secret = temporary / name
        passwords[kind] = secrets.token_hex(32)
        with os.fdopen(os.open(secret, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as stream:
            stream.write(passwords[kind])
        os.environ[f"SAT05_{kind.upper()}_PASSWORD_FILE"] = str(secret)
    os.environ["SAT05_RUNTIME_UID"] = str(os.getuid())
    os.environ["SAT05_RUNTIME_GID"] = str(os.getgid())
    compose = ["docker", "compose", "-p", project, "--env-file", str(credentials), "--env-file", str(runtime),
               "-f", str(HERE / "compose.yaml"), "-f", str(HERE / "compose.identity.yaml"),
               "-f", str(HERE / "compose.sat05.yaml"), "--profile", "sat05"]
    # A prova de navegador usa apenas a chave pública do mesmo Compose.
    anon_line = next(line for line in credentials.read_text().splitlines() if line.startswith("ANON_KEY="))
    passwords["anon"] = anon_line.partition("=")[2]
    try:
        step("compose-build-wait")
        run(compose + ["config", "--quiet"])
        run(compose + ["up", "-d", "--build", "--wait", "--wait-timeout", "150", "db", "kong",
                        "satisfaction-upload", "satisfaction-transfer", "satisfaction-worker"])
        step("disponibilidade-ingresso")
        for _ in range(12):
            try:
                probe(project, "satisfaction-upload", "satisfaction-transfer", 8080, True)
                break
            except SystemExit:
                time.sleep(0.5)
        else:
            raise SystemExit("Ingresso privado SAT-05 indisponível.")
        step("isolamento-rede")
        probe(project, "satisfaction-worker", "satisfaction-transfer", 8080, True)
        probe(project, "satisfaction-transfer", "auth", 9999, True)
        probe(project, "satisfaction-transfer", "storage", 5000, True)
        for service in ("satisfaction-upload", "satisfaction-worker", "satisfaction-transfer"):
            ip = run(["docker", "exec", f"{project}-{service}-1", "python", "-B", "-c",
                      "import socket; print(socket.gethostbyname('sat05-db'))"], capture_output=True)
            if ip.stdout.strip() != "172.30.248.5":
                raise SystemExit("SAT-05 rede: destino do PostgreSQL fora da rede privada.")
            probe(project, service, "sat05-db", 5432, True)
        for consumer in ("satisfaction-upload", "satisfaction-worker"):
            probe(project, consumer, "storage", 5000, False)
            probe(project, consumer, "auth", 9999, False)
            for protected, port in (("storage", 5000), ("auth", 9999), ("rest", 3000)):
                for ip in address(project, protected):
                    probe(project, consumer, ip, port, False)
        for service in ("satisfaction-upload", "satisfaction-worker", "satisfaction-transfer"):
            ports = run(["docker", "port", f"{project}-{service}-1"], capture_output=True).stdout
            if ports.strip():
                raise SystemExit("Uma porta SAT-05 foi publicada.")
        print("PASS SAT-05 rede: conexões necessárias acessíveis, Auth/REST/Storage brutos isolados por DNS e IP, sem portas novas.")
        step("prova-r01")
        verify_r01(project)
        with group("runtime"):
            verify_runtime(project, passwords, (technical_id, technical_email))
    except subprocess.CalledProcessError:
        result = subprocess.run(["docker", "logs", "--tail", "35", f"{project}-db-1"], capture_output=True, text=True)
        for line in (result.stdout + result.stderr).splitlines():
            if any(marker in line for marker in ("pg_hba.conf", "gg-sat05-pg-hba.conf", "invalid regular expression")):
                print(line)
        raise
    finally:
        step("descarte")
        run(compose + ["down", "-v", "--remove-orphans"])
        for kind in ("ingest", "transfer", "worker"):
            (temporary / f"sat05-{kind}.secret").unlink(missing_ok=True)
        end()


if __name__ == "__main__":
    main()
