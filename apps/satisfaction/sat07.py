"""Terminal SAT-07 para DEV pessoal e CI descartável. Sem credenciais em argv."""

import argparse
import getpass
import hashlib
import ipaddress
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryFile
from uuid import UUID
from zipfile import ZipFile

import httpx
import psycopg

from satisfaction_domain.campaign_transfer import MAX_PACKAGE, checked_package, copy_file, sha
from satisfaction_domain.historical import build_plan
from satisfaction_domain.transfer_records import canonical


def local_storage():
    project = "gaucha-gestao-local"
    if os.getenv("GITHUB_ACTIONS") == "true":
        project = os.environ["GG_IDENTITY_CI_PROJECT"]
        if not re.fullmatch(r"gg-identity-ci-\d+-\d+", project):
            raise ValueError

    # Não consultar o ambiente dos containers nem aceitar URLs fornecidas pelo pacote.
    def inspect(service, template):
        return subprocess.check_output(
            [
                "docker",
                "--host",
                "unix:///var/run/docker.sock",
                "inspect",
                "--format",
                template,
                f"{project}-{service}-1",
            ],
            text=True,
            stderr=subprocess.DEVNULL,
            timeout=5,
        ).strip()

    for service, port, expected in (("db", 5432, "54322"), ("kong", 8000, "54321")):
        ports = json.loads(inspect(service, "{{json .NetworkSettings.Ports}}"))
        if not any(
            p["HostIp"] == "127.0.0.1" and p["HostPort"] == expected for p in ports[f"{port}/tcp"]
        ):
            raise ValueError
    addr = ipaddress.IPv4Address(
        inspect(
            "storage", '{{(index .NetworkSettings.Networks "' + project + '_default").IPAddress}}'
        )
    )
    if not addr.is_private or addr.is_loopback:
        raise ValueError
    return f"http://{addr}:5000/object/"


class Importer:
    def __init__(self, db, http, storage, unit):
        self.db = db
        self.http = http
        self.storage = storage
        self.unit = str(unit)

    def call(self, op, **fields):
        body = canonical(dict(op=op, **fields))
        proof = (
            self.http.post(
                "http://127.0.0.1:54321/rest/v1/rpc/sat07_ticket",
                json={"p_unit": self.unit, "p_digest": sha(body)},
            )
            .raise_for_status()
            .json()
        )
        return self.db.execute(
            "select satisfaction_history.run(%s,%s)", (UUID(proof), body.decode())
        ).fetchone()[0]

    def read(self, path, asset):
        digest = hashlib.sha256()
        size = 0
        with self.http.stream("GET", self.storage + "authenticated/" + path) as response:
            response.raise_for_status()
            for chunk in response.iter_raw():
                size += len(chunk)
                if size > asset["bytes"]:
                    raise ValueError
                digest.update(chunk)
        if size != asset["bytes"] or digest.hexdigest() != asset["hash"]:
            raise ValueError("Divergência física.")
        return dict(hash=digest.hexdigest(), bytes=size)

    def transfer(self, archive, asset, source, scope):
        path = asset["bucket"] + "/" + asset["name"]
        for _ in range(2):
            debit = self.call("debit", asset=asset["id"], **scope)
            verified = {}
            if debit["method"] == "POST":
                data = archive.read(source) if isinstance(source, str) else source
                if len(data) != asset["bytes"] or sha(data) != asset["hash"]:
                    raise ValueError
                mime = "application/pdf" if asset["kind"] == "pdf" else "image/jpeg"
                self.http.post(
                    self.storage + path,
                    content=data,
                    headers={"Content-Type": mime, "x-upsert": "false"},
                ).raise_for_status()
            else:
                verified = self.read(path, asset)
            result = self.call("finish", asset=asset["id"], debit=debit["id"], **verified, **scope)
            if result["verified"]:
                return
        raise ValueError("Falta releitura.")

    def execute(self, source, confirmation=None):
        if not self.db.autocommit:
            raise ValueError("O débito requer commit antes do transporte.")
        with TemporaryFile() as frozen:
            package = copy_file(source, frozen, MAX_PACKAGE)["sha256"]
            manifest, digest, rows = checked_package(frozen)
            rid, plan, content = build_plan(manifest, digest, rows, self.unit)
            scope = dict(id=rid, package=package)
            request = dict(**scope, plan=plan, confirmation=confirmation)
            response = self.call("reserve" if confirmation else "preview", **request)
            if "receipt" in response:
                for item in plan["assets"]:
                    self.read(item["bucket"] + "/" + item["name"], item)
                if self.call("preview", **request) != response:
                    raise ValueError
                return response
            if not confirmation:
                return dict(
                    **response,
                    package=package,
                    unit=self.unit,
                    origin=plan["origin"],
                    report=plan["report"],
                    closed=plan["research"]["closed_at"] is not None,
                    competence=plan["research"]["reference_date"],
                )
            with ZipFile(frozen) as archive:
                for asset in plan["assets"]:
                    self.transfer(archive, asset, content[asset["id"]], scope)
            return self.call("publish", **request)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("zip", type=Path)
    parser.add_argument("--unidade", type=UUID, required=True)
    parser.add_argument("--confirmar", type=UUID)
    args = parser.parse_args()
    if not sys.stdin.isatty() or not args.zip.is_file():
        parser.error("Use terminal interativo e arquivo local.")
    try:
        storage = local_storage()
        token = getpass.getpass("Sessão humana (JWT): ")
        password = getpass.getpass("Senha SQL temporária SAT-07: ")
        if not password or not re.fullmatch(r"[\w-]+\.[\w-]+\.[\w-]+", token):
            raise ValueError
        with (
            psycopg.connect(
                host="127.0.0.1",
                port=54322,
                dbname="postgres",
                user="satisfaction_history_login",
                password=password,
                autocommit=True,
                connect_timeout=5,
            ) as db,
            httpx.Client(
                headers={"Authorization": "Bearer " + token, "Accept-Encoding": "identity"},
                trust_env=False,
                follow_redirects=False,
                timeout=40,
            ) as http,
            args.zip.open("rb") as source,
        ):
            result = Importer(db, http, storage, args.unidade).execute(
                source, str(args.confirmar) if args.confirmar else None
            )
            print(json.dumps(result, ensure_ascii=True, indent=2))
    except Exception as error:
        code = error.sqlstate if isinstance(error, psycopg.Error) else type(error).__name__
        sys.exit(
            f"Operação recusada ou incompleta ({code}). Confira sessão, pacote e destino antes de retomar."
        )


if __name__ == "__main__":
    main()
