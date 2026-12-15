#!/usr/bin/env python3
"""Aplica a migration privilegiada SAT-05 somente ao notebook ou à CI descartável."""

import argparse
import os
import re
import subprocess
from pathlib import Path

HERE = Path(__file__).resolve().parent
MIGRATIONS = (
    "20261214173313_sat05_restrict_large_object_creation.sql",
    "20261215103746_sat05_restrict_wal_messages.sql",
)


def apply(project: str) -> None:
    if project == "gaucha-gestao-local":
        scope = "local_dev"
    elif (
        os.environ.get("CI") == "true" and os.environ.get("GITHUB_ACTIONS") == "true"
        and re.fullmatch(r"(?:gg-identity-ci|gaucha-infra-ci)-\d+-\d+", project)
    ):
        scope = "disposable_ci"
    else:
        raise SystemExit("Destino não autorizado para a ACL SAT-05.")
    db = f"{project}-db-1"
    inspect = subprocess.run(
        ["docker", "inspect", "--format",
         '{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.service"}}|{{.State.Health.Status}}', db],
        text=True, capture_output=True, check=True,
    )
    if inspect.stdout.strip() != f"{project}|db|healthy":
        raise SystemExit("Alvo PostgreSQL incompatível com o escopo autorizado.")
    prologue = f"begin;\nset local sat05.operator_scope = '{scope}';"
    for name in MIGRATIONS:
        migration = (HERE / "privileged-migrations" / name).read_text(encoding="utf-8")
        subprocess.run(
            ["docker", "exec", "-i", db, "psql", "-XqAt", "-U", "supabase_admin", "-d", "postgres", "-v", "ON_ERROR_STOP=1"],
            input=migration.replace("begin;", prologue, 1), text=True, check=True,
        )
    print("ACL SAT-05: cinco assinaturas de Large Objects e mensagens no WAL verificadas no destino autorizado.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", required=True)
    apply(parser.parse_args().project)
