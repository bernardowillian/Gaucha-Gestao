"""Compara as contagens SAT-04 com o agregador incorporado e o SQLite sintético opcional."""

import json
import os
import subprocess
import sys
from datetime import date, datetime
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "apps/satisfaction"))

from satisfaction_domain.dashboard import summarize_dashboard

COUNT_KEYS = (
    "valid",
    "blank",
    "pending",
    "invalid",
    "excluded",
    "pending_percent",
    "satisfaction",
    "distribution",
)


def pg_summary(cases):
    output = {}
    for name, data in cases.items():
        overall, indicators = summarize_dashboard(data["groups"])
        output[name] = {
            "counts": overall.model_dump(),
            "indicators": {
                code: item.model_dump() for code, item in indicators.items()
            },
            "researches": data["researches"],
            "forms": data["forms"],
            "manual": data["manual"],
            "imported": data["imported"],
            "recovered": data["recovered"],
            "batches": data["batches"],
            "batches_incomplete": data["batches_incomplete"],
            "batches_unconfirmed": data["batches_unconfirmed"],
            "comments_pending": data["comments_pending"],
            "comments_registered": data["comments_registered"],
            "comments": [item["text"] for item in data["comments"]],
        }
    return output


def check_totals(cases):
    # Valores esperados independentes dos grupos devolvidos pelo PostgreSQL.
    expected = {
        "full": (1, 3, 1, 2, 1, 1, 1, 3, 17, 1, 1, 2, 100 / 3),
        "manual": (1, 1, 1, 0, 0, 1, 0, 1, 7, 0, 0, 0, 0),
        "batch": (1, 2, 0, 2, 1, 0, 1, 2, 10, 1, 1, 2, 50),
        "zero": (1, 1, 1, 0, 0, 0, 0, 1, 7, 0, 0, 0, 0),
        "empty": (1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, None),
        "indicator": (1, 3, 1, 2, 1, 1, 1, 2, 1, 0, 0, 0, 50),
    }
    assert set(cases) == set(expected)
    for name, result in cases.items():
        c = result["counts"]
        actual = (
            result["researches"],
            result["forms"],
            result["manual"],
            result["imported"],
            result["recovered"],
            result["comments_registered"],
            result["comments_pending"],
            *(c[key] for key in COUNT_KEYS[:-3]),
            c["satisfaction"],
        )
        assert actual == expected[name], (name, actual, expected[name])
    assert cases["full"]["counts"]["pending_percent"] == 100 / 24
    assert cases["full"]["indicators"]["apresentacao"]["satisfaction"] == 0
    assert cases["full"]["indicators"]["atendimento"]["satisfaction"] is None
    assert cases["full"]["counts"]["distribution"] == {
        "muito_satisfeito": 1,
        "satisfeito": 0,
        "razoavel": 1,
        "insatisfeito": 1,
        "muito_insatisfeito": 0,
    }


def legacy_snapshot(backend):
    # Preparar o destino antes de importar app.db, que cria o Engine na importação.
    with TemporaryDirectory(prefix="sat04-sqlite-") as tmp:
        os.environ["GAUCHA_DATA_DIR"] = tmp
        os.environ.pop("GAUCHA_PILOT", None)
        os.environ.pop("GAUCHA_HOMOLOGATION", None)
        sys.path.insert(0, str(backend))
        return seed_and_query_legacy(backend)


def seed_and_query_legacy(backend):
    from alembic import command
    from alembic.config import Config
    from app.campaigns import CloseCampaign, close_campaign
    from app.catalog import INDICATORS
    from app.comments import (
        dashboard_comment_columns,
        dashboard_comment_scope,
        record_comment,
    )
    from app.db import database_url, make_engine
    from app.import_management import recalculate_batch
    from app.imports import Decision, Finalization, decide, finalize_batch
    from app.models import (
        AnswerReading,
        Company,
        ImportBatch,
        ImportPage,
        SourceDocument,
        Survey,
        SurveyAnswer,
        SurveyCampaign,
        Unit,
    )
    from app.registry import name_key
    from app.statistics import real_dashboard, summarize
    from app.surveys import (
        add_survey,
        join_survey_pages,
        published_survey,
        survey_scope,
    )
    from fastapi import HTTPException
    from sqlalchemy import select
    from sqlalchemy.orm import Session

    assert name_key("  Café\u00a0Straße\tＫ ﬃ ") == name_key("cafe\u0301 STRASSE k ffi")
    assert name_key("Café") != name_key("Cafe")
    assert name_key("I İ ı Σ ς") == "i i\u0307 ı σ σ"
    assert name_key("A\u001cB\u2003C") == "a b c"
    command.upgrade(Config(str(backend / "alembic.ini")), "head")
    engine = make_engine(database_url())
    try:
        with Session(engine) as db:
            company = Company(name="Sintética", name_key="sintética")
            db.add(company)
            db.flush()
            units = [
                Unit(name=key, name_key=key, company_id=company.id)
                for key in ("A", "B")
            ]
            db.add_all(units)
            db.flush()
            now = datetime(2026, 12, 11, 17)
            a = SurveyCampaign(
                unit_id=units[0].id,
                name="A",
                name_key="a",
                reference_date=date(2384, 4, 1),
                updated_at=now,
            )
            b = SurveyCampaign(
                unit_id=units[1].id,
                name="B",
                name_key="b",
                reference_date=date(2384, 3, 1),
                updated_at=now,
            )
            empty = SurveyCampaign(
                unit_id=units[0].id,
                name="Vazia",
                name_key="vazia",
                reference_date=date(2384, 5, 1),
                updated_at=now,
            )
            db.add_all([a, b, empty])
            db.flush()

            def batch(research, number, status, **fields):
                row = ImportBatch(
                    campaign_id=research.id,
                    unit_id=research.unit_id,
                    competence=research.reference_date,
                    number=number,
                    status=status,
                    created_at=now,
                    **fields,
                )
                db.add(row)
                db.flush()
                return row

            completed = batch(
                a,
                1,
                "completed",
                expected_sheets=5,
                has_page_errors=True,
                finalized_at=now,
            )
            processing = batch(a, 2, "processing")
            batch(b, 1, "queued")

            def document(batch_row, key):
                row = SourceDocument(
                    batch_id=batch_row.id,
                    original_name="sintetico.pdf",
                    storage_key=f"{key}.pdf",
                    sha256=key * 64,
                )
                db.add(row)
                db.flush()
                return row

            doc = document(completed, "a")
            queued_doc = document(processing, "b")

            def form(
                research, answers, batch_row=None, pdf=None, page=None, **page_fields
            ):
                if pdf is not None:
                    db.add(
                        ImportPage(document_id=pdf.id, page_number=page, **page_fields)
                    )
                return add_survey(
                    db,
                    Survey(
                        campaign_id=research.id,
                        unit_id=research.unit_id,
                        competence=research.reference_date,
                        batch_id=batch_row.id if batch_row else None,
                        source_document_id=pdf.id if pdf else None,
                        source_page=page,
                        created_at=now,
                    ),
                    answers,
                )

            def decision(row, code, state):
                db.get(SurveyAnswer, (row.id, code)).state = state

            manual = form(a, {"apresentacao": "razoavel"})
            form(b, {"pratos_dia": "insatisfeito"})
            known = form(
                a,
                {"pratos_dia": "insatisfeito"},
                completed,
                doc,
                1,
                status="recognized",
                comment_status="possible",
            )
            decision(known, "sabor", "excluded")
            decision(known, "higiene_alimentos", "excluded")
            decision(known, "cheiro", "invalid")
            recovered = form(
                a,
                {"pratos_dia": "muito_satisfeito"},
                completed,
                doc,
                2,
                status="failed",
                recovery_state="recovered",
            )
            decision(recovered, "temperatura", "pending")
            form(a, {}, completed, doc, 3, status="recognized", disposition="reference")
            form(
                a, {}, completed, doc, 4, status="recognized", disposition="disregarded"
            )
            form(a, {}, completed, doc, 5, status="geometry", recovery_state="pending")
            form(a, {}, processing, queued_doc, 1, status="queued")
            record_comment(db, manual, None, "transcribed", "Texto revisado")
            record_comment(db, known, None, "dismissed", None, True)
            record_comment(db, recovered, None, "pending", None, True)
            db.add(
                AnswerReading(
                    survey_id=known.id,
                    indicator_code="pratos_dia",
                    automatic_state="valid",
                    features=[],
                    detected_options=["razoavel"],
                    confirmed_options=["razoavel"],
                    rule="best_marked_option_v1",
                    reason="Sintético",
                )
            )
            known_id, completed_id = known.id, completed.id
            db.commit()
            assert decide(
                db,
                known_id,
                "pratos_dia",
                Decision(action="choose", option="insatisfeito"),
            ) == {
                "state": "valid",
                "option": "insatisfeito",
            }
            assert completed.finalized_at is None
            db.commit()
            finalize_batch(
                db,
                completed_id,
                Finalization(confirmed=True, justification="Conferência sintética"),
            )
            assert completed.finalized_at is not None
            assert db.scalars(
                join_survey_pages(select(Survey.id)).where(
                    Survey.campaign_id == a.id,
                    published_survey(),
                )
            ).all() == [manual.id, known.id, recovered.id]

            output = {}
            for key, filters in {
                "full": {
                    "campaign_id": a.id,
                    "unit_id": a.unit_id,
                    "competence": date(2384, 4, 20),
                },
                "manual": {"campaign_id": a.id, "manual_only": True},
                "batch": {"batch_id": completed.id},
                "zero": {"campaign_id": b.id},
                "empty": {"campaign_id": empty.id},
                "indicator": {"campaign_id": a.id},
            }.items():
                d = real_dashboard(db, **filters)
                registered, pending, query = dashboard_comment_scope(db, **filters)
                texts = [
                    row["text"]
                    for row in db.execute(dashboard_comment_columns(query)).mappings()
                ]
                indicators = {
                    row.code: row.model_dump(exclude={"code", "label"})
                    for row in d.indicators
                }
                counts = {name: getattr(d, name) for name in COUNT_KEYS}
                if key == "indicator":
                    counts = indicators["pratos_dia"]
                    indicators = {
                        code: counts
                        if code == "pratos_dia"
                        else summarize([]).model_dump()
                        for code, _ in INDICATORS
                    }
                output[key] = {
                    "counts": counts,
                    "indicators": indicators,
                    "researches": d.campaigns,
                    "forms": d.surveys,
                    "manual": d.manual_surveys,
                    "imported": d.imported_surveys,
                    "recovered": d.recovered_surveys,
                    "batches": d.batches,
                    "batches_incomplete": d.batches_incomplete,
                    "batches_unconfirmed": d.batches_unconfirmed,
                    "comments_pending": pending,
                    "comments_registered": registered,
                    "comments": texts,
                }
            # Exceção histórica reproduzida no legado, reservada à transferência SAT-07.
            historical = batch(b, 2, "failed")
            historical.created_at = None
            historical_pdf = document(historical, "c")
            old = add_survey(
                db,
                Survey(
                    campaign_id=b.id,
                    unit_id=b.unit_id,
                    competence=b.reference_date,
                    batch_id=historical.id,
                    source_document_id=historical_pdf.id,
                    source_page=2,
                ),
                {},
            )
            db.commit()
            assert (
                db.scalar(
                    survey_scope(
                        join_survey_pages(select(Survey.id)).where(published_survey()),
                        None,
                        None,
                        historical.id,
                    )
                )
                == old.id
            )
            emptied_batch = batch(empty, 1, "completed")
            recalculate_batch(db, emptied_batch)
            assert emptied_batch.is_empty and emptied_batch.status == "failed"
            empty_id = empty.id
            db.commit()
            try:
                close_campaign(db, empty_id, CloseCampaign())
            except HTTPException as error:
                assert error.status_code == 409
                assert error.detail["imports"] == 0
                assert error.detail["incomplete"] == 1
            else:
                raise AssertionError("O lote esvaziado deve exigir confirmação")
            db.rollback()
            assert (
                close_campaign(db, empty_id, CloseCampaign(confirm=True))["status"]
                == "closed"
            )
            print(
                "PASS SAT-04 R01: lote esvaziado no legado exige a mesma confirmação."
            )
            return output
    finally:
        engine.dispose()


def main():
    results = pg_summary(json.load(sys.stdin))
    check_totals(results)
    print(
        "PASS SAT-04: 6 recortes PostgreSQL, 8 indicadores, distribuição, ausência e 0%."
    )
    legacy_root = os.environ.get("SAT04_LEGACY_ROOT")
    if legacy_root:
        backend = Path(legacy_root).resolve() / "backend"
        repo = backend.parent
        revision = subprocess.check_output(
            ["git", "-C", str(repo), "rev-parse", "HEAD"], text=True
        ).strip()
        assert revision == "aee5f9b6327fde3ce31e20475e704ff42d9de9f0"
        assert not subprocess.check_output(
            ["git", "-C", str(repo), "status", "--porcelain"], text=True
        )
        original = legacy_snapshot(backend)
        for name, values in results.items():
            for key, value in values.items():
                assert value == original[name][key], (
                    name,
                    key,
                    value,
                    original[name][key],
                )
        print(
            "PASS SAT-04: 6 recortes equivalentes às consultas legadas no SQLite 0013 temporário."
        )


if __name__ == "__main__":
    main()
