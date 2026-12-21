"""Regressões do transporte de recortes de uma folha sintética."""

import asyncio
import hashlib
import warnings
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from threading import Barrier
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
            return list(worker.page_evidence(connection, None, job, {}, 1, crops, executor))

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
