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


def test_metadata_multiple_files_and_complement():
    import base64
    import json

    from sat05_upload import upload_metadata

    def encode(value):
        return base64.b64encode(json.dumps(value).encode()).decode()

    assert upload_metadata(None) == {}
    data = {
        "expected_sheets": 96,
        "batch_name": " Lote  Único ",
        "reference_pages": {"1": [2, 1], "2": [1]},
    }
    assert upload_metadata(encode(data)) == {
        "expected_sheets": 96,
        "batch_name": "Lote Único",
        "reference_pages": {"1": [1, 2], "2": [1]},
    }
    assert upload_metadata(encode({"reference_pages": {"2": [1]}}), True)
    with pytest.raises(HTTPException):
        upload_metadata(encode(data), True)
    for bad in (
        {"expected_sheets": True},
        {"expected_sheets": 10001},
        {"batch_name": "a" * 121},
        {"reference_pages": {"0": [1]}},
        {"reference_pages": {"1": [1, 1]}},
    ):
        with pytest.raises(HTTPException):
            upload_metadata(encode(bad))


def test_invalid_reference_before_any_file(monkeypatch):
    import base64

    import sat05_upload as api

    async def call(_request, _token, operation, _payload):
        if operation == "sat05_begin":
            return [{"operation_id": str(uuid4()), "body_started": True}]
        assert operation == "sat05_confirm"

    async def stream():
        yield b"synthetic"

    spool = SimpleNamespace(
        write=lambda _: None,
        finish=lambda: [SimpleNamespace(path="one"), SimpleNamespace(path="two")],
        close=lambda: None,
    )
    request = SimpleNamespace(
        app=SimpleNamespace(state=SimpleNamespace(file_limit=100)),
        headers={
            "authorization": "Bearer synthetic",
            "x-sat-metadata": base64.b64encode(b'{"reference_pages":{"2":[2]}}').decode(),
        },
        stream=stream,
    )
    monkeypatch.setattr(api, "rpc", call)
    monkeypatch.setattr(api, "UploadSpool", lambda *_args: spool)
    monkeypatch.setattr(api, "read_isolated", lambda path, _: {"pages": 2 if path == "one" else 1})
    monkeypatch.setattr(api, "upload_file", lambda *_: pytest.fail("Nenhum upload esperado"))
    with pytest.raises(HTTPException) as failure:
        asyncio.run(api.upload(request, uuid4(), uuid4(), 1))
    assert failure.value.status_code == 422
