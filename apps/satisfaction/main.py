"""API local da prova SAT-02. A autoridade pertence ao PostgREST e ao Core."""
from contextlib import asynccontextmanager
from typing import Annotated
from uuid import UUID

import httpx
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, ConfigDict, Field
from starlette.middleware.trustedhost import TrustedHostMiddleware

GATEWAY = "http://127.0.0.1:54321"
DOCUMENT_MAX_BYTES = 65536
PRIVATE_HEADERS = {"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"}
bearer = HTTPBearer(auto_error=False)


@asynccontextmanager
async def lifespan(application: FastAPI):
    async with httpx.AsyncClient(
        trust_env=False, follow_redirects=False, timeout=5.0
    ) as gateway:
        application.state.gateway = gateway
        yield


app = FastAPI(
    docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan, max_body_size=4096,
    telemetry={"tracing": False, "metrics": False, "logs": False, "auto_configure": False},
)
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])


class ProbeResearch(BaseModel):
    id: UUID
    unit_id: UUID
    label: str
    score: int
    comment_excerpt: str
    version: int


class ProbeUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    score: Annotated[int, Field(ge=0, le=100)]
    version: Annotated[int, Field(ge=1, lt=2147483647)]


@app.middleware("http")
async def private_responses(request: Request, call_next):
    response = await call_next(request)
    response.headers.update(PRIVATE_HEADERS)
    return response


@app.exception_handler(RequestValidationError)
async def invalid_payload(_request: Request, _error: RequestValidationError):
    return JSONResponse({"detail": "Dados inválidos para a operação."}, status_code=422)


def require_bearer(credential: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)]):
    if credential is None:
        raise HTTPException(401, "Sessão necessária.", headers={"WWW-Authenticate": "Bearer"})
    return credential.credentials


Token = Annotated[str, Depends(require_bearer)]


async def rpc(request: Request, token: str, operation: str, payload: dict) -> list[ProbeResearch]:
    try:
        response = await request.app.state.gateway.send(httpx.Request(
            "POST", f"{GATEWAY}/rest/v1/rpc/sat02_{operation}", json=payload,
            headers={"Authorization": f"Bearer {token}"},
        ))
    except httpx.HTTPError:
        raise HTTPException(503, "Fronteira de dados indisponível.") from None
    if response.status_code == 401:
        raise HTTPException(401, "Sessão inválida.", headers={"WWW-Authenticate": "Bearer"})
    if response.status_code == 403:
        raise HTTPException(403, "Operação indisponível para a sessão.")
    if response.status_code == 409:
        raise HTTPException(409, "Versão desatualizada.")
    if not response.is_success:
        raise HTTPException(503, "Fronteira de dados indisponível.")
    try:
        return [ProbeResearch.model_validate(row) for row in response.json()]
    except (TypeError, ValueError):
        raise HTTPException(503, "Resposta inválida da fronteira de dados.") from None


@app.get("/health")
async def health():
    return {"status": "ok"}


@app.get("/api/satisfaction/v1/probe/researches")
async def researches(request: Request, token: Token):
    records = await rpc(request, token, "read", {})
    return {"items": records, "count": len(records)}


@app.get("/api/satisfaction/v1/probe/researches/{research_id}")
async def research(request: Request, token: Token, research_id: UUID):
    records = await rpc(request, token, "read", {"p_id": str(research_id)})
    if not records:
        raise HTTPException(404, "Recurso indisponível.")
    return records[0]


@app.patch("/api/satisfaction/v1/probe/researches/{research_id}")
async def update_research(request: Request, token: Token, research_id: UUID, update: ProbeUpdate):
    records = await rpc(request, token, "update", {
        "p_id": str(research_id), "p_score": update.score, "p_version": update.version,
    })
    if len(records) != 1:
        raise HTTPException(503, "Resposta inválida da fronteira de dados.")
    return records[0]


@app.get("/api/satisfaction/v1/probe/researches/{research_id}/document")
async def read_document(request: Request, token: Token, research_id: UUID):
    await research(request, token, research_id)
    url = f"{GATEWAY}/storage/v1/object/authenticated/satisfaction-sat02/{research_id}.pdf"
    try:
        upstream = await request.app.state.gateway.send(httpx.Request(
            "GET", url, headers={"Authorization": f"Bearer {token}", "Accept-Encoding": "identity"},
        ), stream=True)
        try:
            if upstream.status_code in (400, 401, 403, 404):
                raise HTTPException(404, "Documento indisponível.")
            if upstream.status_code != 200 or upstream.headers.get("content-type") != "application/pdf":
                raise HTTPException(503, "Armazenamento indisponível.")
            content = bytearray()
            async for chunk in upstream.aiter_bytes():
                if len(content) + len(chunk) > DOCUMENT_MAX_BYTES:
                    raise HTTPException(503, "Documento excede o limite da prova.")
                content.extend(chunk)
        finally:
            await upstream.aclose()
    except httpx.HTTPError:
        raise HTTPException(503, "Armazenamento indisponível.") from None
    return Response(
        bytes(content), media_type="application/pdf",
        headers={"Content-Disposition": 'attachment; filename="sat02.pdf"'},
    )
