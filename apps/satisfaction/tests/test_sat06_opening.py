import asyncio
import warnings
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest

# O FastAPI fixado ainda importa o alias obsoleto do OpenTelemetry.
with warnings.catch_warnings():
    warnings.filterwarnings(
        "ignore",
        message=r"The opentelemetry\._logs module is deprecated since version 1\.46\.0",
        category=DeprecationWarning,
    )
    from fastapi import HTTPException

    from sat05_upload import rpc


@pytest.mark.parametrize(
    ("operation", "status", "code", "message", "rejected"),
    [
        ("sat05_begin", 409, "PT409", "Pesquisa ou lote alterado", True),
        ("sat05_begin", 429, "PT429", "Cota de ingestão indisponível", True),
        ("sat05_begin", 403, "42501", "Operação indisponível", True),
        ("sat05_begin", 401, "PGRST301", "Sessão vencida", True),
        ("sat05_begin", 409, "PT409", "Abertura não reutilizável", False),
        ("sat05_begin", 409, "23505", "Pesquisa ou lote alterado", False),
        ("sat05_begin", 429, "gateway", "", False),
        ("sat05_begin", 403, "gateway", "", False),
        ("sat05_begin", 401, "gateway", "", False),
        ("sat05_confirm", 403, "42501", "Operação indisponível", False),
        ("sat05_reserve", 409, "PT409", "Pesquisa ou lote alterado", False),
    ],
)
def test_only_identifies_begin_rejection(operation, status, code, message, rejected):
    key = str(uuid4())

    async def call():
        def respond(_request):
            return httpx.Response(status, json={"code": code, "message": message})

        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(client=client)))
            await rpc(request, "synthetic", operation, {"p_request": key})

    with pytest.raises(HTTPException) as failure:
        asyncio.run(call())
    assert failure.value.status_code == status
    if rejected:
        assert failure.value.detail == {"code": "sat05_begin_rejected", "request_id": key}
    else:
        assert isinstance(failure.value.detail, str)


def test_no_terminal_success_when_close_is_uncertain(monkeypatch):
    import sat05_upload as api

    async def call(_request, _token, operation, _payload):
        if operation == "sat05_begin":
            return [{"operation_id": str(uuid4()), "body_started": True}]
        assert operation == "sat05_confirm"
        raise HTTPException(503)

    async def stream():
        yield b"synthetic"

    async def duplicate(*_args):
        return {"ordinal": 1, "status": "duplicate"}

    spool = SimpleNamespace(
        write=lambda _: None, finish=lambda: [SimpleNamespace(path="synthetic")], close=lambda: None
    )
    request = SimpleNamespace(
        app=SimpleNamespace(state=SimpleNamespace(file_limit=100)),
        headers={"authorization": "Bearer synthetic"},
        stream=stream,
    )
    monkeypatch.setattr(api, "rpc", call)
    monkeypatch.setattr(api, "UploadSpool", lambda *_args: spool)
    monkeypatch.setattr(api, "read_isolated", lambda *_args: {"pages": 1})
    monkeypatch.setattr(api, "upload_file", duplicate)
    with pytest.raises(HTTPException) as failure:
        asyncio.run(api.upload(request, uuid4(), uuid4(), 1))
    assert failure.value.status_code == 503
