"""Pacotes sintéticos. Casos de test_campaign_transfer.py do legado aee5f9b."""

import base64
import io
from zipfile import ZIP_DEFLATED, ZipFile

import cv2
import pytest

from satisfaction_domain.campaign_transfer import checked_package, read_json, sha
from satisfaction_domain.catalog import INDICATORS, OPTIONS
from satisfaction_domain.transfer_records import CATALOG, canonical, reconciliation
from satisfaction_domain.transfer_schema import COLUMNS

from synthetic_pdf import form, pdf_bytes

AT = "2026-01-02T12:00:00"
MONTH = "2026-01-01"


def package(version=2, change=None, alter=None, compression=0):
    rows = {name: [] for name in COLUMNS}

    def add(table, **fields):
        record = dict.fromkeys(COLUMNS[table])
        record.update(fields)
        rows[table].append(record)
        return record

    add("companies", id=-1, name="Sintética", name_key=":gaucha:unidades:", active=True)
    add(
        "units",
        id=1,
        company_id=-1,
        name="Unidade Sintética",
        name_key="unidade sintética",
        active=True,
    )
    for index, (code, label) in enumerate(INDICATORS):
        add("survey_indicators", code=code, label=label, position=index + 1)
    name = f"Histórica sintética v{version}"
    add(
        "survey_campaigns",
        id=1,
        unit_id=1,
        name=name,
        name_key=name.casefold(),
        reference_date=MONTH,
        updated_at=AT,
        closed_at=AT if version == 2 else None,
        last_batch_number=1,
    )
    context = dict(unit_id=1, campaign_id=1, competence=MONTH)
    add(
        "import_batches",
        **context,
        id=1,
        status="completed",
        number=1,
        is_empty=False,
        has_page_errors=False,
        created_at=AT if version == 2 else None,
    )
    image = form(comment=version == 2)
    pdf = pdf_bytes([image, form()] if version == 2 else [image])
    crop = base64.b64encode(cv2.imencode(".jpg", image[:24, :50])[1]).decode()
    add(
        "source_documents",
        id=1,
        batch_id=1,
        original_name="teste.pdf",
        sha256=sha(pdf),
        byte_size=len(pdf) if version == 2 else None,
    )
    add("document_fingerprints", document_id=1, sha256=sha(pdf))
    add("surveys", **context, id=1)
    add("surveys", **context, id=2, batch_id=1, source_document_id=1, source_page=1)
    if version == 2:
        add("surveys", **context, id=3, batch_id=1, source_document_id=1, source_page=2)
    for fid in range(1, version + 2):
        for i, (code, _) in enumerate(INDICATORS):
            option = list(OPTIONS)[i % 5] if i < 5 else None
            add(
                "survey_answers",
                survey_id=fid,
                indicator_code=code,
                state="valid" if option else "blank",
                final_option=option,
            )
    if version == 2:
        page = dict(
            document_id=1,
            page_number=1,
            status="recognized",
            algorithm_version="omr-2.2.0",
            elapsed_ms=50,
        )
        add("import_pages", **page, recovery_retry=False, comment_status="possible")
        failed = {**page, "status": "geometry", "page_number": 2}
        add("page_attempts", **failed, id=2, processed_at=AT)
        add(
            "import_pages",
            **failed,
            recovery_state="recovered",
            recovery_retry=False,
            recovery_log={
                "events": [
                    dict(
                        action="save",
                        at=AT + "+00:00",
                        request_id="12345678-abcd-4def-8888-0123456789ab",
                        justification=None,
                        failed_attempt={"status": "geometry"},
                        marks={
                            a["indicator_code"]: [a["final_option"]] if a["final_option"] else []
                            for a in rows["survey_answers"]
                            if a["survey_id"] == 3
                        },
                        selected={
                            a["indicator_code"]: a["final_option"]
                            for a in rows["survey_answers"]
                            if a["survey_id"] == 3
                        },
                        rule="best_marked_option_v1",
                        evidence="original_pdf",
                        comment=None,
                    )
                ]
            },
            comment_crop=crop,
        )
        add("page_attempts", **page, id=1, processed_at=AT)
        ref = dict(survey_id=2, indicator_code=INDICATORS[0][0])
        add(
            "answer_readings",
            **ref,
            automatic_state="blank",
            features=[],
            detected_options=[],
            reason="teste",
            crop=crop,
        )
        add(
            "review_decisions",
            **ref,
            id=1,
            action="choose",
            previous_state="blank",
            state="valid",
            option="muito_satisfeito",
            decided_at=AT,
        )
        add("reading_archives", **ref, id=1, attempt_id=1, reading={"state": "blank"}, crop=crop)
        add("import_events", id=1, batch_id=1, at=AT, action="recover", details={"document_id": 1})
        add(
            "survey_comments",
            survey_id=2,
            state="transcribed",
            text="Teste",
            detected=True,
            crop=crop,
            updated_at=AT,
        )
        add("comment_revisions", survey_id=2, id=1, state="transcribed", text="Teste", at=AT)
    origin = dict(installation=str(version) * 32, campaign=1)
    manifest = dict(
        format="gaucha-pesquisa",
        version=version,
        record_schema="04.6" if version == 1 else "page-recovery",
        catalog=CATALOG,
        provenance=dict(
            origin=origin,
            exporter=origin,
            producer_omr="omr-2.2.0",
            observed_omr=[] if version == 1 else ["omr-2.2.0"],
            experimental=False,
        ),
        summary=dict(
            forms=version + 1,
            published_forms=version + 1,
            batches=1,
            pdfs=1,
            valid=5 * (version + 1),
            blank=3 * (version + 1),
            pending=0,
            transcribed=int(version == 2),
            comment_pending=0,
        ),
    )
    if change:
        change(rows)
    files = {"records.json": canonical(rows), "pdf/1.pdf": pdf}
    manifest["files"] = {n: dict(size=len(b), sha256=sha(b)) for n, b in files.items()}
    if alter:
        alter(manifest, files)
    result = io.BytesIO()
    with ZipFile(result, "w", compression) as archive:
        for n, b in files.items():
            archive.writestr(n, b)
        archive.writestr("manifest.json", canonical(manifest))
    return result


@pytest.mark.parametrize("version", [1, 2])
def test_roundtrip(version):
    manifest, digest, rows = checked_package(package(version))
    report = reconciliation(rows)
    assert digest == sha(canonical(manifest))
    assert report["published"] == list(range(1, version + 2))
    assert report["total"]["distribution"] == dict.fromkeys(OPTIONS, version + 1)
    assert report["total"]["satisfaction"] == 40
    assert [v["valid"] for v in report["criteria"].values()] == [version + 1] * 5 + [0] * 3
    assert len(rows["review_decisions"]) == version - 1
    assert rows["surveys"][1]["created_at"] is None


@pytest.mark.parametrize(
    "change",
    [
        lambda r: r["survey_answers"].pop(),
        lambda r: r["surveys"][0].update(unit_id=2),
        lambda r: r["import_pages"][0].update(recovery_log={}),
        lambda r: r["reading_archives"][0].update(attempt_id=2),
        lambda r: r["survey_answers"][0].update(final_option=None),
        lambda r: r["import_batches"][0].update(status="processing"),
        lambda r: r["survey_indicators"][0].update(label="Outro"),
        lambda r: r["source_documents"][0].update(sha256="0" * 64),
        lambda r: r["surveys"][1].update(source_page=3),
    ],
)
def test_invalid_record(change):
    with pytest.raises(ValueError):
        checked_package(package(change=change))


def test_integrity():
    for source in (
        package(alter=lambda m, f: m["summary"].update(valid=0)),
        package(alter=lambda m, f: f.update({"../x": b"x"})),
        package(alter=lambda m, f: f.update({"records.json": b"x" * len(f["records.json"])})),
        package(compression=ZIP_DEFLATED),
    ):
        with pytest.raises(ValueError):
            checked_package(source)
    with pytest.raises(ValueError):
        read_json(b'{"a":1,"a":2}')
