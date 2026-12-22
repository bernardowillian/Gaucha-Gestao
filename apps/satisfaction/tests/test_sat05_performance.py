"""Regressões do transporte de recortes de uma folha sintética."""

import asyncio
import hashlib
import warnings
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager, nullcontext
from threading import Barrier, Event
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import psycopg
import pytest

import sat05_worker as worker

# O FastAPI fixado ainda importa o alias obsoleto do OpenTelemetry.
with warnings.catch_warnings():
    warnings.filterwarnings(
        "ignore",
        message=r"The opentelemetry\._logs module is deprecated since version 1\.46\.0",
        category=DeprecationWarning,
    )
    from fastapi import HTTPException

    import sat05_transfer as transfer


@pytest.fixture
def page(monkeypatch):
    events = []
    ids = [uuid4() for _ in range(3)]
    job = {"attempt_id": uuid4(), "fence": 9}
    crops = [("answer", "sabor", b"a"), ("answer", "cheiro", b"b"), ("comment", None, b"c")]

    @contextmanager
    def transaction():
        events.append("begin")
        yield
        events.append("commit")

    def scalar(connection, query, args):
        assert args[:2] == (job["attempt_id"], 9)
        events.append(query)
        if query == worker.RENEW:
            return True
        return ids[events.count(worker.PLAN) - 1]

    def run():
        connection = SimpleNamespace(transaction=transaction)
        with ThreadPoolExecutor(max_workers=2) as executor:
            plans = worker.plan_evidence(connection, job, 1, crops)
            return worker.send_plans(connection, None, job, {}, plans, executor)

    monkeypatch.setattr(worker, "scalar", scalar)
    monkeypatch.setattr(worker, "refresh_if_due", lambda *_: None)
    monkeypatch.setattr(worker, "png_bytes", lambda value: value)
    return run, events, ids


def test_plan_commits_before_bounded_transfer(page, monkeypatch):
    run, events, ids = page
    barrier = Barrier(2, timeout=3)

    def send(client, job, tokens, key, data, digest):
        assert events[-1] == "commit"
        assert digest == hashlib.sha256(data).digest()
        if key in ids[:2]:
            barrier.wait()
        return key

    monkeypatch.setattr(worker, "send_evidence", send)
    assert run() == ids
    assert events == ["begin", worker.RENEW, *([worker.PLAN] * 3), "commit"]


def test_denied_plan_stops_before_network(page, monkeypatch):
    run, events, ids = page
    ids[-1] = None
    monkeypatch.setattr(worker, "send_evidence", lambda *_: pytest.fail("envio indevido"))
    with pytest.raises(worker.WorkError, match="transport"):
        run()
    assert "commit" not in events


def test_failure_does_not_schedule_next_pair(page, monkeypatch):
    run, _, ids = page
    sent = []

    def send(client, job, tokens, key, data, digest):
        sent.append(key)
        raise worker.WorkError("integrity")

    monkeypatch.setattr(worker, "send_evidence", send)
    with pytest.raises(worker.WorkError, match="integrity"):
        run()
    assert set(sent) == set(ids[:2])


def test_sql_reuse_checks_each_debit_and_discards_broken_connection(monkeypatch):
    state = SimpleNamespace(idle=[], password="unused")
    request = SimpleNamespace(app=SimpleNamespace(state=state), method="GET")
    connection = AsyncMock()
    connection.closed = False
    connect = AsyncMock(return_value=connection)
    monkeypatch.setattr(psycopg.AsyncConnection, "connect", connect)
    connection.execute.return_value.fetchone.side_effect = [("ok",), None]

    async def exercise():
        args = (request, uuid4(), uuid4(), "satisfaction-evidence", "sample.png", uuid4())
        assert await transfer.debit(*args) == ("ok",)
        with pytest.raises(HTTPException) as denied:
            await transfer.debit(*args, uuid4())
        assert denied.value.status_code == 403
        connection.execute.side_effect = psycopg.OperationalError()
        with pytest.raises(HTTPException) as broken:
            await transfer.debit(*args)
        assert broken.value.status_code == 503

    asyncio.run(exercise())
    connect.assert_awaited_once()
    assert connect.await_args.kwargs["autocommit"]
    assert connection.execute.await_count == 3
    connection.close.assert_awaited_once()
    assert not state.idle


def test_resume_after_uncertain_post_requires_matching_readback():
    data = b"synthetic"
    key = uuid4()
    job = {"proof": uuid4()}
    tokens = {"access_token": "fixture"}
    calls = []

    def handle(request):
        calls.append(request.method)
        if request.method == "POST":
            raise worker.httpx.ReadTimeout("uncertain")
        return worker.httpx.Response(
            200,
            headers={
                "Content-Type": "image/png",
                "X-SAT05-Object": str(uuid4()),
                "X-SAT05-Transfer": str(uuid4()),
                "X-SAT05-Version": "v1",
            },
            stream=worker.httpx.ByteStream(data),
        )

    with worker.httpx.Client(transport=worker.httpx.MockTransport(handle)) as client:
        send = worker.send_evidence
        with pytest.raises(worker.WorkError, match="integrity"):
            send(client, job, tokens, key, data, hashlib.sha256(b"wrong").digest())
        receipt = send(client, job, tokens, key, data, hashlib.sha256(data).digest())
        assert receipt["id"] == str(key)
        assert receipt["version"] == "v1"
    assert calls == ["POST", "GET"] * 2


def test_free_slot_starts_third_object_before_first_finishes(page, monkeypatch):
    run, _, ids = page
    started = Event()

    def send(client, job, tokens, key, data, digest):
        if key == ids[0]:
            assert started.wait(3)
        if key == ids[2]:
            started.set()
        return key

    monkeypatch.setattr(worker, "send_evidence", send)
    assert run() == ids


def test_reader_failure_does_not_publish_partial_document(monkeypatch):
    job = {
        "attempt_id": uuid4(),
        "fence": 3,
        "page_count": 2,
        "page_number": None,
        "object_key": "fixture.pdf",
        "byte_size": 1,
        "sha256": b"",
    }
    sql = []
    reading = Event()
    sent = Event()

    def read(path, page, **kwargs):
        if not page:
            return {"pages": 2}
        if page == 1:
            return {"comment_crop": b"png"}
        reading.set()
        assert sent.wait(3)
        raise worker.IsolatedPdfError("fixture")

    def send(*args):
        assert reading.wait(3)
        sent.set()
        return {}

    def scalar(connection, query, args):
        sql.append(query)
        return uuid4()

    connection = SimpleNamespace(
        execute=lambda *_: SimpleNamespace(fetchone=lambda: job),
        transaction=nullcontext,
    )
    monkeypatch.setattr(worker, "scalar", scalar)
    monkeypatch.setattr(worker, "refresh_if_due", lambda *_: None)
    monkeypatch.setattr(worker, "object_stream", lambda *_: None)
    monkeypatch.setattr(worker, "png_bytes", lambda value: value)
    monkeypatch.setattr(worker, "page_result", lambda *_: {"rows": []})
    monkeypatch.setattr(worker, "read_isolated", read)
    monkeypatch.setattr(worker, "send_evidence", send)
    assert worker.process_next(connection, None, {})
    assert sent.is_set()
    assert sql == [worker.RENEW, worker.RENEW, worker.PLAN, worker.FAIL]
