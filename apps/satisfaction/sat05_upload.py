"""Entrada de uploads SAT-05 com autenticação do titular em cada RPC."""

import asyncio
import base64
import hashlib
import json
import os
import tempfile
import unicodedata
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated
from uuid import UUID

import httpx
import psycopg
from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.responses import JSONResponse

from satisfaction_domain.isolated_pdf import MAX_PAGES, PDF_BYTES, IsolatedPdfError, read_isolated
from satisfaction_domain.upload_spool import UploadError, UploadSpool

REST = "http://kong:8000/rest/v1/rpc/"
INGRESS = "http://satisfaction-transfer:8080/transfer/satisfaction-originals/"
SEAL = "select satisfaction_ingest.seal_validated_file(%s,%s,%s,%s,%s,%s)"
RECEIPT = "select satisfaction_ingest.record_verified_object(%s,%s,%s,%s,%s,%s,%s)"
PRIVATE = {"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"}


@asynccontextmanager
async def lifespan(application: FastAPI):
    limit = int(os.environ["SAT05_MAX_PDF_BYTES"])
    if not 0 < limit <= PDF_BYTES:
        raise RuntimeError("Limite efetivo de PDF inválido.")
    application.state.file_limit = limit
    application.state.password = Path("/run/secrets/sat05_ingest_password").read_text().strip()
    if not application.state.password:
        raise RuntimeError("Segredo do ingresso ausente.")
    async with httpx.AsyncClient(trust_env=False, follow_redirects=False, timeout=30.0) as client:
        application.state.client = client
        yield


app = FastAPI(
    lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None, max_body_size=95_000_000
)


@app.middleware("http")
async def private_responses(request: Request, call_next):
    result = await call_next(request)
    result.headers.update(PRIVATE)
    return result


def bearer(header: str | None) -> str:
    scheme, _, token = (header or "").partition(" ")
    if (
        scheme.lower() != "bearer"
        or not token
        or len(token) > 8192
        or any(c.isspace() for c in token)
    ):
        raise HTTPException(401, "Sessão necessária.", headers={"WWW-Authenticate": "Bearer"})
    return token


async def rpc(request: Request, token: str, operation: str, payload: dict):
    client = request.app.state.client
    try:
        response = await client.post(
            REST + operation,
            json=payload,
            headers={"Authorization": f"Bearer {token}"},
        )
        if response.status_code in (401, 403, 409, 429):
            if operation == "sat05_begin":
                # Um PT409 de abertura existente/vencida nunca prova ausência.
                error = response.json()
                if isinstance(error, dict) and (
                    (response.status_code == 401 and error.get("code") in ("PGRST301", "PGRST303"))
                    or (response.status_code == 403 and error.get("code") == "42501")
                    or (response.status_code == 429 and error.get("code") == "PT429")
                    or (
                        response.status_code == 409
                        and error.get("code") == "PT409"
                        and error.get("message") == "Pesquisa ou lote alterado"
                    )
                ):
                    raise HTTPException(
                        response.status_code,
                        {"code": "sat05_begin_rejected", "request_id": payload["p_request"]},
                    )
            raise HTTPException(response.status_code, "Operação de ingestão indisponível.")
        response.raise_for_status()
        return response.json()
    except httpx.HTTPError, ValueError:
        raise HTTPException(503, "Fronteira de ingestão indisponível.") from None


async def database(request: Request, query: str, arguments: tuple):
    try:
        async with await psycopg.AsyncConnection.connect(
            host="sat05-db",
            user="satisfaction_ingest_login",
            dbname="postgres",
            connect_timeout=3,
            password=request.app.state.password,
            autocommit=True,
        ) as connection:
            cursor = await connection.execute(query, arguments)
            row = await cursor.fetchone()
            return row[0] if row else None
    except psycopg.Error:
        raise HTTPException(503, "Fronteira de ingestão indisponível.") from None


async def file_chunks(path: Path):
    with path.open("rb") as stream:
        while chunk := await asyncio.to_thread(stream.read, 64 * 1024):
            yield chunk


async def verify_object(client, path, headers, size, sha256):
    count = 0
    measured = hashlib.sha256()
    try:
        async with client.stream("GET", path, headers=headers) as response:
            if (
                response.status_code != 200
                or response.headers.get("content-type") != "application/pdf"
            ):
                raise HTTPException(409, "Original pendente de reconciliação.")
            if response.headers.get("content-encoding", "identity") != "identity":
                raise HTTPException(409, "Representação de objeto inesperada.")
            async for chunk in response.aiter_raw():
                count += len(chunk)
                if count > size:
                    raise HTTPException(409, "Original divergente da reserva.")
                measured.update(chunk)
            if count != size or measured.digest() != sha256:
                raise HTTPException(409, "Original divergente da reserva.")
            return (
                UUID(response.headers["x-sat05-transfer"]),
                UUID(response.headers["x-sat05-object"]),
                response.headers["x-sat05-version"],
            )
    except httpx.HTTPError, KeyError, ValueError:
        raise HTTPException(409, "Original pendente de reconciliação.") from None


async def upload_file(request, token, operation, ordinal, pdf, pages):
    file_id = await database(
        request, SEAL, (operation, ordinal, pdf.size, pages, pdf.sha256, pdf.original_name)
    )
    response = await rpc(
        request, token, "sat05_reserve", {"p_operation": str(operation), "p_file": str(file_id)}
    )
    if not isinstance(response, list) or len(response) != 1:
        raise HTTPException(503, "Resposta de reserva inválida.")
    reserved = response[0]
    if reserved.get("status") == "duplicate":
        return {"ordinal": ordinal, "status": "duplicate"}
    if reserved.get("status") == "confirmed":
        return {"ordinal": ordinal, "status": "confirmed", "document_id": str(file_id)}
    if reserved.get("object_key") != str(file_id) + ".pdf" or not reserved.get("transfer_proof"):
        raise HTTPException(503, "Resposta de reserva inválida.")
    path = INGRESS + reserved["object_key"]
    headers = {
        "Authorization": f"Bearer {token}",
        "X-SAT05-Proof": reserved["transfer_proof"],
        "Accept-Encoding": "identity",
    }
    client = request.app.state.client
    if reserved.get("status") == "reserved":
        try:
            await client.post(
                path,
                headers={
                    **headers,
                    "Content-Type": "application/pdf",
                    "Content-Length": str(pdf.size),
                },
                content=file_chunks(pdf.path),
            )
        except httpx.HTTPError:
            # A resposta pode ter falhado depois da escrita. Conferir a chave exata.
            pass
    transfer, object_id, version = await verify_object(client, path, headers, pdf.size, pdf.sha256)
    await database(
        request, RECEIPT, (operation, file_id, transfer, object_id, version, pdf.size, pdf.sha256)
    )
    confirmed = await rpc(
        request, token, "sat05_confirm", {"p_operation": str(operation), "p_file": str(file_id)}
    )
    if confirmed != str(file_id):
        raise HTTPException(503, "Resposta de confirmação inválida.")
    return {"ordinal": ordinal, "status": "confirmed", "document_id": confirmed}


def upload_metadata(encoded, complement=False):
    if encoded is None:
        return {}
    try:
        if len(encoded) > 7500:
            raise ValueError
        data = json.loads(base64.b64decode(encoded, validate=True).decode("utf-8"))
        if not isinstance(data, dict) or data.keys() - {
            "expected_sheets",
            "batch_name",
            "reference_pages",
        }:
            raise ValueError
        if complement and data.keys() - {"reference_pages"}:
            raise ValueError
        if "expected_sheets" in data:
            expected = data["expected_sheets"]
            if type(expected) is not int or not 1 <= expected <= 10000:
                raise ValueError
        if "batch_name" in data:
            if not isinstance(data["batch_name"], str):
                raise ValueError
            name = unicodedata.normalize("NFC", " ".join(data["batch_name"].split()))
            if not name or len(name) > 120 or not name.isprintable():
                raise ValueError
            data["batch_name"] = name
        refs = data.get("reference_pages", {})
        if not isinstance(refs, dict):
            raise ValueError
        for key, pages in refs.items():
            if (
                key != str(int(key))
                or not 1 <= int(key) <= 40
                or not isinstance(pages, list)
                or not pages
            ):
                raise ValueError
            if any(type(n) is not int or not 1 <= n <= MAX_PAGES for n in pages) or len(
                set(pages)
            ) != len(pages):
                raise ValueError
            pages.sort()
        if sum(map(len, refs.values())) > MAX_PAGES:
            raise ValueError
        if not refs:
            data.pop("reference_pages", None)
        return data
    except ValueError, RecursionError:
        raise HTTPException(422, "Metadados inválidos.") from None


@app.post("/api/satisfaction/v1/researches/{research_id}/uploads")
async def upload(
    request: Request,
    research_id: UUID,
    request_id: Annotated[UUID, Header(alias="Idempotency-Key")],
    version: Annotated[int, Header(alias="If-Match", ge=1)],
    batch_id: Annotated[UUID | None, Header(alias="X-Batch-Id")] = None,
    batch_version: Annotated[int | None, Header(alias="X-Batch-Version", ge=1)] = None,
):
    token = bearer(request.headers.get("authorization"))
    metadata = upload_metadata(request.headers.get("x-sat-metadata"), batch_id is not None)
    opened = await rpc(
        request,
        token,
        "sat05_begin",
        {
            "p_research": str(research_id),
            "p_research_version": version,
            "p_request": str(request_id),
            "p_batch": str(batch_id) if batch_id else None,
            "p_batch_version": batch_version,
            "p_metadata": metadata,
        },
    )
    if not isinstance(opened, list) or len(opened) != 1:
        raise HTTPException(503, "Resposta de abertura inválida.")
    operation = UUID(opened[0]["operation_id"])
    if opened[0]["body_started"] is not True:
        return JSONResponse({"operation_id": str(operation), "status": "existing"}, status_code=202)
    try:
        with tempfile.TemporaryDirectory(prefix="sat05-") as temp:
            spool = UploadSpool(
                request.headers.get("content-type", ""), Path(temp), request.app.state.file_limit
            )
            try:
                async with asyncio.timeout(30):
                    async for fragment in request.stream():
                        spool.write(fragment)
                    files = spool.finish()
            finally:
                spool.close()
            page_counts = []
            for file in files:
                result = await asyncio.to_thread(read_isolated, file.path, 0)
                pages = result.get("pages")
                if type(pages) is not int or pages <= 0:
                    raise HTTPException(422, "PDF rejeitado pela validação.")
                page_counts.append(pages)
            if sum(page_counts) > MAX_PAGES:
                raise HTTPException(413, "Quantidade de páginas acima do limite.")
            for key, refs in metadata.get("reference_pages", {}).items():
                if int(key) > len(files) or max(refs) > page_counts[int(key) - 1]:
                    raise HTTPException(
                        422, {"code": "sat05_begin_rejected", "request_id": str(request_id)}
                    )
            outcomes = []
            for ordinal, (file, pages) in enumerate(zip(files, page_counts, strict=True), start=1):
                outcomes.append(await upload_file(request, token, operation, ordinal, file, pages))
            result = {"operation_id": str(operation), "files": outcomes}
    except UploadError as error:
        raise HTTPException(error.status, str(error)) from None
    except TimeoutError:
        raise HTTPException(408, "Tempo de envio excedido.") from None
    except IsolatedPdfError:
        raise HTTPException(422, "PDF rejeitado pela validação.") from None
    finally:
        try:
            await rpc(
                request, token, "sat05_confirm", {"p_operation": str(operation), "p_file": None}
            )
        except HTTPException:
            # Não entregar sucesso terminal sem confirmação de encerramento.
            closed = False
        else:
            closed = True
    if not closed:
        raise HTTPException(503, "Encerramento pendente de reconciliação.")
    return result
