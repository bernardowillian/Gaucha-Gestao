"""Ingresso privado de objetos, com débito confirmado antes do transporte."""

import asyncio
import base64
import hashlib
import json
import os
import re
import tempfile
from collections import deque
from contextlib import asynccontextmanager
from pathlib import Path
from time import monotonic, time
from uuid import UUID

import httpx
import psycopg
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import Response, StreamingResponse

AUTH = "http://auth:9999/user"
AUTH_TOKEN = "http://auth:9999/token"
STORAGE = "http://storage:5000/object/"
EXECUTE = "select * from satisfaction_transfer.authorize_transfer(%s,%s,%s,%s,%s,%s,%s)"
KEY = r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}"
OBJECTS = {
    "satisfaction-originals": ("pdf", "application/pdf", 64 * 1024 * 1024),
    "satisfaction-evidence": ("png", "image/png", 16 * 1024 * 1024),
}
PRIVATE = {"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"}


@asynccontextmanager
async def lifespan(application: FastAPI):
    application.state.password = Path("/run/secrets/sat05_transfer_password").read_text().strip()
    application.state.issuer = os.environ["SAT05_AUTH_ISSUER"]
    application.state.slots = asyncio.BoundedSemaphore(2)
    application.state.idle = []
    application.state.auth_slot = asyncio.Lock()
    application.state.rejected = deque()
    consumers = json.loads(os.getenv("SAT05_CONSUMERS") or "{}")
    if not isinstance(consumers, dict) or len(consumers) > 2:
        raise RuntimeError("Lista de consumidores técnicos inválida.")
    application.state.consumers = {email: UUID(user_id) for email, user_id in consumers.items()}
    application.state.refresh = {}
    if not application.state.password:
        raise RuntimeError("Segredo do ingresso ausente.")
    async with httpx.AsyncClient(trust_env=False, follow_redirects=False, timeout=10.0) as client:
        application.state.client = client
        try:
            yield
        finally:
            for connection in application.state.idle:
                await connection.close()


app = FastAPI(
    lifespan=lifespan,
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
    max_body_size=64 * 1024 * 1024,
)


@app.middleware("http")
async def private_responses(request: Request, call_next):
    rejected = request.app.state.rejected
    now = monotonic()
    while rejected and rejected[0] <= now - 60:
        rejected.popleft()
    if len(rejected) >= 300:
        response = Response(status_code=429)
    else:
        response = await call_next(request)
        if 400 <= response.status_code < 500:
            rejected.append(monotonic())
    response.headers.update(PRIVATE)
    return response


async def verified_claims(request: Request, authorization: str):
    match = re.fullmatch(
        r"Bearer ([A-Za-z0-9_-]+\.([A-Za-z0-9_-]+)\.[A-Za-z0-9_-]+)", authorization, re.IGNORECASE
    )
    if not match or len(authorization) > 8199:
        raise HTTPException(401, "Sessão necessária.")
    try:
        raw = match.group(2)
        claims = json.loads(
            base64.b64decode(raw + "=" * (-len(raw) % 4), altchars=b"-_", validate=True)
        )
        if (
            claims.get("iss") != request.app.state.issuer
            or claims.get("role") != "authenticated"
            or claims.get("aud") != "authenticated"
            or claims.get("is_anonymous") is True
            or type(claims.get("exp")) is not int
            or claims["exp"] <= time()
        ):
            raise ValueError
        user = UUID(claims["sub"])
        session = UUID(claims["session_id"])
    except ValueError, TypeError, AttributeError, KeyError:
        raise HTTPException(401, "Sessão inválida.") from None
    try:
        response = await request.app.state.client.get(
            AUTH, headers={"Authorization": authorization}
        )
        if response.status_code != 200 or response.json().get("id") != str(user):
            raise HTTPException(401, "Sessão inválida.")
    except httpx.HTTPError, ValueError, AttributeError:
        raise HTTPException(503, "Autoridade de identidade indisponível.") from None
    return user, session


async def identity(request: Request):
    authorization = request.headers.get("authorization", "")
    user, session = await verified_claims(request, authorization)
    try:
        proof = UUID(request.headers["x-sat05-proof"])
    except ValueError, KeyError:
        raise HTTPException(403, "Transferência indisponível.") from None
    return user, session, proof, authorization


@app.post("/technical-session/{grant}")
async def technical_session(request: Request, grant: str):
    if grant not in ("password", "refresh_token") or request.url.query:
        raise HTTPException(404, "Sessão indisponível.")
    payload = bytearray()
    try:
        async with asyncio.timeout(5):
            async for data in request.stream():
                if len(payload) + len(data) > 4096:
                    raise HTTPException(413, "Credencial acima do limite.")
                payload.extend(data)
        body = json.loads(payload)
    except ValueError, TimeoutError:
        raise HTTPException(400, "Credencial inválida.") from None
    if not isinstance(body, dict):
        raise HTTPException(400, "Credencial inválida.")
    expected = None
    async with request.app.state.auth_slot:
        refresh = request.app.state.refresh
        if grant == "password":
            email, password = body.get("email"), body.get("password")
            if (
                set(body) != {"email", "password"}
                or not isinstance(email, str)
                or email not in request.app.state.consumers
                or not isinstance(password, str)
                or not 8 <= len(password.encode()) <= 72
            ):
                raise HTTPException(403, "Sessão indisponível.")
            expected_user = request.app.state.consumers[email]
        else:
            token = body.get("refresh_token")
            if (
                set(body) != {"refresh_token"}
                or not isinstance(token, str)
                or not re.fullmatch(r"[a-zA-Z0-9_-]{8,2048}", token)
            ):
                raise HTTPException(403, "Sessão indisponível.")
            expected = refresh.get(hashlib.sha256(token.encode()).digest())
            if expected is None:
                raise HTTPException(403, "Sessão indisponível.")
            expected_user, _ = expected
        try:
            result = await request.app.state.client.post(
                AUTH_TOKEN, params={"grant_type": grant}, json=body
            )
            if result.status_code != 200:
                raise HTTPException(403, "Sessão indisponível.")
            issued = result.json()
            access, new_refresh = issued["access_token"], issued["refresh_token"]
            user, session = await verified_claims(request, "Bearer " + access)
            if user != expected_user or (expected is not None and expected != (user, session)):
                raise HTTPException(403, "Sessão indisponível.")
            new_digest = hashlib.sha256(new_refresh.encode()).digest()
        except httpx.HTTPError, KeyError, TypeError, ValueError:
            raise HTTPException(503, "Autoridade de identidade indisponível.") from None
        for digest, binding in tuple(refresh.items()):
            if binding[0] == user:
                del refresh[digest]
        refresh[new_digest] = (user, session)
        return {"access_token": access, "refresh_token": new_refresh}


async def debit(request, user, session, bucket, key, proof, finish=None):
    # Só há dois slots e cada um executa um débito por vez. Reutilizar apenas
    # o transporte SQL do login fixo, sempre em autocommit e sem repetir comandos.
    idle = request.app.state.idle
    connection = idle.pop() if idle else None
    try:
        if connection is None or connection.closed:
            connection = await psycopg.AsyncConnection.connect(
                host="sat05-db",
                user="satisfaction_transfer_login",
                dbname="postgres",
                connect_timeout=3,
                password=request.app.state.password,
                autocommit=True,
            )
        cursor = await connection.execute(
            EXECUTE, (user, session, bucket, key, request.method, proof, finish)
        )
        decision = await cursor.fetchone()
        idle.append(connection)
    except BaseException as error:
        if connection is not None:
            await connection.close()
        if isinstance(error, psycopg.Error):
            raise HTTPException(503, "Fronteira de transferência indisponível.") from None
        raise
    if decision is None:
        raise HTTPException(403, "Transferência indisponível.")
    return decision


async def copy_exact(chunks, target, size):
    count = 0
    async for data in chunks:
        count += len(data)
        if count > size:
            raise HTTPException(409, "Transferência divergente da reserva.")
        await asyncio.to_thread(target.write, data)
    if count != size:
        raise HTTPException(409, "Transferência incompleta.")
    await asyncio.to_thread(target.seek, 0)


async def chunks(stream):
    while data := await asyncio.to_thread(stream.read, 64 * 1024):
        yield data


@app.api_route("/transfer/{bucket}/{key}", methods=["GET", "POST"])
async def transfer(request: Request, bucket: str, key: str):
    config = OBJECTS.get(bucket)
    if (
        config is None
        or request.url.query
        or not re.fullmatch(KEY + r"\." + config[0], key)
        or request.scope.get("raw_path") != f"/transfer/{bucket}/{key}".encode()
    ):
        raise HTTPException(404, "Objeto indisponível.")
    if any(name in request.headers for name in ("range", "if-range", "if-none-match", "x-upsert")):
        raise HTTPException(400, "Cabeçalho de objeto não permitido.")
    try:
        await asyncio.wait_for(request.app.state.slots.acquire(), 1.0)
    except TimeoutError:
        raise HTTPException(429, "Concorrência de transferência excedida.") from None
    stream = None
    transfer_id = None
    delegated = False
    user = session = proof = None
    try:
        async with asyncio.timeout(30):
            user, session, proof, authorization = await identity(request)
            transfer_id, size, storage_id, version = await debit(
                request, user, session, bucket, key, proof
            )
            mime = config[1]
            if not 0 < size <= config[2]:
                raise HTTPException(413, "Tamanho de objeto acima do limite.")
            if request.method == "POST" and storage_id is not None:
                raise HTTPException(409, "A chave já possui uma instância que exige conferência.")
            client = request.app.state.client
            upstream = (
                STORAGE + ("authenticated/" if request.method == "GET" else "") + f"{bucket}/{key}"
            )
            stream = tempfile.TemporaryFile()
            if request.method == "POST":
                if request.headers.get("content-type") != mime:
                    raise HTTPException(415, "Tipo de objeto inválido.")
                await copy_exact(request.stream(), stream, size)
                result = await client.post(
                    upstream,
                    headers={
                        "Authorization": authorization,
                        "Content-Type": mime,
                        "Content-Length": str(size),
                        "X-Upsert": "false",
                    },
                    content=chunks(stream),
                )
                if not result.is_success:
                    raise HTTPException(409, "Escrita pendente de reconciliação.")
                return Response(status_code=201)
            if storage_id is None or not version:
                raise HTTPException(404, "Objeto indisponível.")
            async with client.stream(
                "GET",
                upstream,
                headers={"Authorization": authorization, "Accept-Encoding": "identity"},
            ) as result:
                if result.status_code != 200 or result.headers.get("content-type") != mime:
                    raise HTTPException(404, "Objeto indisponível.")
                if result.headers.get("content-encoding", "identity") != "identity":
                    raise HTTPException(409, "Representação de objeto inesperada.")
                await copy_exact(result.aiter_raw(), stream, size)
            await debit(request, user, session, bucket, key, proof, transfer_id)
            completed_id = transfer_id
            transfer_id = None

            # A cópia integral precede a resposta, com comprimento e identidade medidos.
            # Fechar o arquivo e liberar o slot mesmo quando o destinatário desconectar.
            async def deliver():
                try:
                    async with asyncio.timeout(30):
                        async for part in chunks(stream):
                            yield part
                finally:
                    stream.close()
                    request.app.state.slots.release()

            delegated = True
            return StreamingResponse(
                deliver(),
                media_type=mime,
                headers={
                    "Content-Length": str(size),
                    "X-SAT05-Transfer": str(completed_id),
                    "X-SAT05-Object": str(storage_id),
                    "X-SAT05-Version": version,
                },
            )
    except TimeoutError, httpx.HTTPError:
        raise HTTPException(504, "Transferência interrompida.") from None
    finally:
        if not delegated:
            try:
                if transfer_id is not None:
                    await debit(request, user, session, bucket, key, proof, transfer_id)
            except HTTPException:
                # A aquisição já foi confirmada e expira mesmo se a finalização falhar.
                pass
            finally:
                if stream is not None:
                    stream.close()
                request.app.state.slots.release()
