"""Consumidor SAT-05 sem listener, com sessão técnica vinculada previamente."""

import base64
import binascii
import hashlib
import json
import os
import re
import struct
import sys
import tempfile
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from pathlib import Path
from time import monotonic, sleep, time
from uuid import UUID

import httpx
import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from satisfaction_domain.catalog import ANSWER_STATES, DEFAULT_MODEL, MODELS, OPTIONS
from satisfaction_domain.isolated_pdf import ENGINES, IsolatedPdfError, read_isolated

INGRESS = "http://satisfaction-transfer:8080/"
PNG = b"\x89PNG\r\n\x1a\n"
MAX_PNG = 16 * 1024 * 1024
CLAIM = "select * from satisfaction_work.claim()"
RENEW = "select satisfaction_work.renew(%s,%s) as ok"
FAIL = "select satisfaction_work.fail(%s,%s,%s) as ok"
PLAN = "select satisfaction_work.plan_evidence(%s,%s,%s,%s,%s,%s,%s,%s) as id"
COMPLETE = "select satisfaction_work.complete(%s,%s,%s) as ok"


class WorkError(Exception):
    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


def scalar(connection, query, arguments):
    row = connection.execute(query, arguments).fetchone()
    if not row:
        raise WorkError("transport")
    return next(iter(row.values()))


def lease_args(job):
    return job["attempt_id"], job["fence"]


def renew(connection, job):
    if scalar(connection, RENEW, lease_args(job)) is None:
        raise WorkError("transport")


def read_tokens(data):
    try:
        tokens = json.loads(data)
        if not isinstance(tokens, dict):
            raise ValueError
        bearer, refresh = tokens.get("access_token"), tokens.get("refresh_token")
        if not isinstance(bearer, str) or not isinstance(refresh, str) or not bearer or not refresh:
            raise ValueError
        if len(bearer) > 8192 or len(refresh) > 2048 or any(c.isspace() for c in bearer + refresh):
            raise ValueError
        return {"access_token": bearer, "refresh_token": refresh}
    except ValueError, RecursionError:
        raise WorkError("malformed") from None


def rotate(client, tokens):
    response = client.post(
        INGRESS + "technical-session/refresh_token", json={"refresh_token": tokens["refresh_token"]}
    )
    if response.status_code != 200:
        raise WorkError("transport")
    replacement = read_tokens(response.content)
    tokens.update(replacement)


def refresh_if_due(client, tokens):
    try:
        payload = tokens["access_token"].split(".")[1]
        claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
        expires = claims["exp"]
        if type(expires) is not int:
            raise ValueError
    except KeyError, IndexError, ValueError, TypeError, RecursionError:
        raise WorkError("malformed") from None
    if time() >= expires - 120:
        rotate(client, tokens)


def headers(tokens, job):
    return {
        "Authorization": "Bearer " + tokens["access_token"],
        "X-SAT05-Proof": str(job["proof"]),
        "Accept-Encoding": "identity",
    }


def object_stream(client, bucket, key, job, tokens, mime, size, sha256, sink=None):
    with client.stream(
        "GET", INGRESS + f"transfer/{bucket}/{key}", headers=headers(tokens, job)
    ) as response:
        if response.status_code != 200 or response.headers.get("content-type") != mime:
            raise WorkError("transport")
        if response.headers.get("content-encoding", "identity") != "identity":
            raise WorkError("integrity")
        count = 0
        digest = hashlib.sha256()
        for chunk in response.iter_raw():
            count += len(chunk)
            if count > size:
                raise WorkError("integrity")
            digest.update(chunk)
            if sink is not None:
                sink.write(chunk)
        if count != size or digest.digest() != sha256:
            raise WorkError("integrity")
        return response.headers


def png_bytes(value):
    try:
        if not isinstance(value, str) or len(value) > (MAX_PNG + 2) // 3 * 4:
            raise ValueError
        data = base64.b64decode(value, validate=True)
        if len(data) < 45 or len(data) > MAX_PNG or not data.startswith(PNG):
            raise ValueError
        if data[8:16] != b"\x00\x00\x00\x0dIHDR" or data[-12:] != b"\x00\x00\x00\x00IEND\xaeB`\x82":
            raise ValueError
        width, height = struct.unpack_from(">II", data, 16)
        if not (0 < width <= 2700 and 0 < height <= 2700 and width * height <= 4_000_000):
            raise ValueError
        offset = 8
        has_data = False
        while offset < len(data):
            length = struct.unpack_from(">I", data, offset)[0]
            end = offset + 8 + length
            if end + 4 > len(data):
                raise ValueError
            kind = data[offset + 4 : offset + 8]
            if (
                binascii.crc32(memoryview(data)[offset + 4 : end])
                != struct.unpack_from(">I", data, end)[0]
            ):
                raise ValueError
            has_data |= kind == b"IDAT"
            offset = end + 4
            if kind == b"IEND":
                break
        if not has_data or offset != len(data):
            raise ValueError
        return data
    except ValueError, binascii.Error, struct.error:
        raise WorkError("malformed") from None


def send_evidence(client, job, tokens, evidence_id, data, digest):
    bucket = "satisfaction-evidence"
    key = f"{evidence_id}.png"
    try:
        client.post(
            INGRESS + f"transfer/{bucket}/{key}",
            headers={**headers(tokens, job), "Content-Type": "image/png"},
            content=data,
        )
    except httpx.HTTPError:
        pass
    response = object_stream(client, bucket, key, job, tokens, "image/png", len(data), digest)
    try:
        return {
            "id": str(evidence_id),
            "bytes": len(data),
            "sha256": digest.hex(),
            "object_id": str(UUID(response["x-sat05-object"])),
            "version": response["x-sat05-version"],
            "transfer_id": str(UUID(response["x-sat05-transfer"])),
        }
    except ValueError, KeyError:
        raise WorkError("integrity") from None


def plan_evidence(connection, job, page, crops, engine=ENGINES[DEFAULT_MODEL]):
    # Validar antes dos locks. O coordenador não aguarda HTTP dentro da transação.
    prepared = []
    for kind, indicator, encoded in crops:
        if encoded is not None:
            data = png_bytes(encoded)
            prepared.append((kind, indicator, data, hashlib.sha256(data).digest()))
    if not prepared:
        return []
    plans = []
    with connection.transaction():
        renew(connection, job)
        for kind, indicator, data, digest in prepared:
            args = (*lease_args(job), page, engine, kind, indicator, len(data), digest)
            evidence_id = scalar(connection, PLAN, args)
            if not isinstance(evidence_id, UUID):
                raise WorkError("transport")
            plans.append((evidence_id, data, digest))

    return plans


def send_plans(connection, client, job, tokens, plans, executor):
    # O coordenador mantém a ordem dos recibos mesmo quando a segunda vaga libera antes.
    renewed = monotonic()
    receipts = []
    pending = {}
    for plan in plans:
        if len(pending) == 2:
            done, _ = wait(pending, return_when=FIRST_COMPLETED)
            for future in done:
                receipts[pending.pop(future)] = future.result()
        if monotonic() - renewed >= 30:
            renew(connection, job)
            renewed = monotonic()
        refresh_if_due(client, tokens)
        future = executor.submit(send_evidence, client, job, tokens.copy(), *plan)
        pending[future] = len(receipts)
        receipts.append(None)
    for future, index in pending.items():
        receipts[index] = future.result()
    return receipts


def page_result(result, page, model=DEFAULT_MODEL):
    rows = result.get("rows")
    reason = result.get("reason_code")
    raster = result.get("raster_sha256")
    comment = result.get("comment_status")
    if reason is not None and (not isinstance(reason, str) or len(reason) > 80):
        raise WorkError("malformed")
    if raster is not None and (
        not isinstance(raster, str) or not re.fullmatch(r"[a-f0-9]{64}", raster)
    ):
        raise WorkError("malformed")
    if comment not in (None, "none", "possible", "unreadable"):
        raise WorkError("malformed")
    if rows is None:
        if "geometry" in result:
            state = "geometry"
        elif "error" in result and reason == "render":
            state = "failed"
        else:
            raise WorkError("processing")
    else:
        if (
            result.get("algorithm_version") != ENGINES[model]
            or not isinstance(rows, list)
            or len(rows) != len(MODELS[model])
        ):
            raise WorkError("malformed")
        state = "recognized"
    return {
        "page": page,
        "algorithm": ENGINES[model],
        "status": state,
        "reason": reason,
        "raster_sha256": raster,
        "comment_status": comment,
        "rows": [],
    }


def answer_result(row, indicator):
    if not isinstance(row, dict):
        raise WorkError("malformed")
    state, suggested = row.get("state"), row.get("suggested")
    confirmed, rule = row.get("confirmed", []), row.get("rule")
    if (
        state not in ANSWER_STATES
        or suggested is not None
        and (not isinstance(suggested, str) or suggested not in OPTIONS)
        or state == "valid"
        and suggested is None
        or not isinstance(confirmed, list)
        or len(confirmed) > len(OPTIONS)
        or any(not isinstance(mark, str) or mark not in OPTIONS for mark in confirmed)
        or len(set(confirmed)) != len(confirmed)
        or rule not in (None, "best_marked_option_v1")
    ):
        raise WorkError("malformed")
    reason = row.get("reason_code")
    if reason is not None and (not isinstance(reason, str) or len(reason) > 80):
        raise WorkError("malformed")
    return {
        "indicator": indicator,
        "state": state,
        "suggested": suggested,
        "confirmed": confirmed,
        "rule": rule,
        "reason_code": reason,
    }


def document_plans(connection, client, job, tokens, path, pages, reader, output, model):
    # Um único leitor confinado adianta no máximo uma folha do mesmo documento.
    refresh_if_due(client, tokens)
    renew(connection, job)
    reading = reader.submit(read_isolated, path, pages[0], png_evidence=True, model=model)
    for index, page in enumerate(pages):
        result = reading.result()
        item = page_result(result, page, model)
        crops = []
        for row, (indicator, _) in zip(result.get("rows", []), MODELS[model]):
            item["rows"].append(answer_result(row, indicator))
            crops.append(("answer", indicator, row.get("crop")))
        crops.append(("comment", None, result.get("comment_crop")))
        plans = plan_evidence(connection, job, page, crops, ENGINES[model])
        if index + 1 < len(pages):
            refresh_if_due(client, tokens)
            if not plans:  # Com recortes, o planejamento já renovou o lease.
                renew(connection, job)
            reading = reader.submit(
                read_isolated, path, pages[index + 1], png_evidence=True, model=model
            )
        yield from plans
        output["pages"].append(item)


def process(connection, client, job, tokens):
    # Ausente apenas num banco anterior à SAT-M01, onde só existe o Modelo 01.
    model = job.get("form_model", DEFAULT_MODEL)
    if model not in MODELS:
        raise WorkError("malformed")
    output = {"pages": [], "evidence": []}
    with (
        tempfile.TemporaryDirectory(prefix="sat05-work-") as workdir,
        ThreadPoolExecutor(max_workers=2) as executor,
        ThreadPoolExecutor(max_workers=1) as reader,
    ):
        path = Path(workdir) / "original.pdf"
        with path.open("xb") as sink:
            object_stream(
                client,
                "satisfaction-originals",
                job["object_key"],
                job,
                tokens,
                "application/pdf",
                job["byte_size"],
                job["sha256"],
                sink,
            )
        inspected = read_isolated(path, 0)
        if inspected.get("pages") != job["page_count"]:
            raise WorkError("integrity")
        pages = [job["page_number"]] if job["page_number"] else range(1, job["page_count"] + 1)
        plans = document_plans(connection, client, job, tokens, path, pages, reader, output, model)
        output["evidence"] = send_plans(connection, client, job, tokens, plans, executor)
    return output


def process_next(connection, client, tokens):
    job = connection.execute(CLAIM).fetchone()
    if not job:
        return False
    try:
        result = process(connection, client, job, tokens)
        if not scalar(connection, COMPLETE, (*lease_args(job), Jsonb(result))):
            raise WorkError("transport")
    except (WorkError, IsolatedPdfError, httpx.HTTPError) as error:
        reason = (
            error.code
            if isinstance(error, WorkError)
            else ("processing" if isinstance(error, IsolatedPdfError) else "transport")
        )
        scalar(connection, FAIL, (*lease_args(job), reason))
    return True


def main():
    role = os.environ["SAT05_CONSUMER_ROLE"]
    if not re.fullmatch(r"satisfaction_consumer_[a-z0-9_]{1,32}", role):
        raise SystemExit("Identidade de consumidor inválida.")
    password = Path("/run/secrets/sat05_worker_password").read_text().strip()
    tokens = read_tokens(sys.stdin.buffer.readline(16_385))
    with httpx.Client(trust_env=False, follow_redirects=False, timeout=30.0) as client:
        initial = True
        while True:
            try:
                if initial:
                    rotate(client, tokens)
                    initial = False
                refresh_if_due(client, tokens)
                with psycopg.connect(
                    host="sat05-db",
                    user=role,
                    dbname="postgres",
                    password=password,
                    connect_timeout=3,
                    autocommit=True,
                    row_factory=dict_row,
                ) as connection:
                    worked = process_next(connection, client, tokens)
            except psycopg.Error, httpx.HTTPError, WorkError:
                # O lease vence no banco se a conexão falhar. Uma sessão vencida
                # impede novas aquisições até que a autenticação seja retomada.
                worked = False
            if not worked:
                sleep(2)


if __name__ == "__main__":
    main()
