"""Pacotes sintéticos. Casos de test_campaign_transfer.py do legado aee5f9b."""

import base64
import io
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

import cv2
import pytest

from satisfaction_domain.campaign_transfer import checked_package, read_json, sha
from satisfaction_domain.catalog import INDICATORS, OPTIONS
from satisfaction_domain.transfer_records import CATALOG, canonical, reconciliation
from satisfaction_domain.transfer_schema import COLUMNS

from synthetic_pdf import form, pdf_bytes

AT = "2026-01-02T12:00:00"
MONTH = "2026-01-01"


def package(version=2, change=None, alter=None, compression=0, suffix=b""):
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
    # O sufixo distingue o hash entre pacotes e precisa terminar em %%EOF.
    pdf = pdf_bytes([image, form()] if version == 2 else [image]) + suffix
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
            archive.writestr(ZipInfo(n), b, compress_type=compression)
        archive.writestr(ZipInfo("manifest.json"), canonical(manifest), compress_type=compression)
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
        lambda r: r["survey_answers"][8].update(final_option="razoavel"),
        lambda r: r["survey_answers"][16].update(final_option="razoavel"),
        lambda r: r["review_decisions"][0].update(action="invented"),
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


@pytest.mark.parametrize(
    "limit", ["MAX_PDF", "MAX_MANIFEST", "MAX_METADATA", "MAX_ENTRIES", "MAX_PACKAGE"]
)
def test_limits(monkeypatch, limit):
    from satisfaction_domain import campaign_transfer

    monkeypatch.setattr(campaign_transfer, limit, 1)
    with pytest.raises(ValueError):
        checked_package(package())


def test_jpeg_and_catalog():
    for field in (b"not an image", b"\xff\xd8\xffbroken\xff\xd9"):
        with pytest.raises(ValueError):
            checked_package(
                package(
                    change=lambda r: r["answer_readings"][0].update(
                        crop=base64.b64encode(field).decode()
                    )
                )
            )
    with pytest.raises(ValueError):
        checked_package(package(change=lambda r: r["survey_indicators"][0].update(position=0)))


def test_mapping_and_receipts():
    from satisfaction_domain.historical import build_plan

    def receipts(rows):
        rows["manual_survey_deletions"].append(
            dict(
                survey_id=50, campaign_id=1, unit_id=1, deleted_at=AT, valid=8, blank=0, comments=0
            )
        )
        rows["import_deletions"].append(
            dict(
                kind="document",
                target_id=60,
                campaign_id=1,
                batch_id=1,
                deleted_at=AT,
                preview_version="1" * 64,
                batch_id_max=1,
                document_id_max=60,
                survey_id_max=51,
            )
        )
        rows["import_events"][0]["details"].update(retired_document_id=60, original_batch_id=7)

    raw = checked_package(package(change=receipts))
    unit = "aa1f3afe-26a5-4e03-b1be-397eb305745a"
    rid, plan, content = build_plan(*raw, unit)
    assert (rid, plan, content) == build_plan(*raw, unit)
    assert plan["map"]["units"]["[1]"] == unit
    assert "[60]" in plan["map"]["source_documents"]
    assert "[50]" in plan["map"]["surveys"]
    assert "[7]" in plan["map"]["import_batches"]
    assert len(plan["records"]) == sum(map(len, raw[2].values()))
    assert (
        plan["page_decisions"][0]["details"]["legacy"]
        == raw[2]["import_pages"][1]["recovery_log"]["events"][0]
    )
    assert plan["answer_revisions"][0]["final_option"] == "muito_satisfeito"
    assert plan["answer_readings"][0]["automatic_state"] == "blank"
    for item in plan["assets"]:
        if item["kind"] != "pdf":
            assert sha(content[item["id"]]) == item["hash"]
    _, legacy, _ = build_plan(*checked_package(package(1)), unit)
    assert legacy["forms"][1]["missing_page"] and legacy["pages"] == []
    assert legacy["forms"][0]["created_at"] is None


UNIT = "aa1f3afe-26a5-4e03-b1be-397eb305745a"


def attempt(number, algorithm="omr-2.2.0", day=3, **fields):
    record = dict.fromkeys(COLUMNS["page_attempts"])
    record.update(
        id=number,
        document_id=1,
        page_number=1,
        status="recognized",
        elapsed_ms=50,
        algorithm_version=algorithm,
        processed_at=f"2026-01-0{day}T12:00:00",
    )
    record.update(fields)
    return record


def original(rows):
    return next(r for r in rows["page_attempts"] if r["id"] == 1)


def recovery(rows, state):
    """A página 1 falha depois da leitura e entra em recuperação no dia 4."""
    event = dict(
        action="pending",
        at="2026-01-04T12:00:00+00:00",
        request_id="22345678-abcd-4def-8888-0123456789ab",
    )
    log = {"events": [event]}
    rows["import_pages"][0].update(status="geometry", recovery_state=state, recovery_log=log)


AUDIT = {"recovery_audit_rows": []}


def unchanged(rows):
    pass


def later_reading(rows):
    rows["page_attempts"].append(attempt(3))


def latest_without_algorithm(rows):
    rows["page_attempts"].append(attempt(3, None))


def only_without_algorithm(rows):
    original(rows).update(algorithm_version=None)


def vote_algorithm_differs(rows):
    rows["survey_answers"][8].update(algorithm_version="omr-2.1.0")


def page_algorithm_differs(rows):
    original(rows).update(algorithm_version="omr-2.1.0")


def only_page_algorithm_differs(rows):
    # Voto e tentativa coincidem. Só a página reconhecida contradiz (A01).
    rows["survey_answers"][8].update(algorithm_version="omr-2.2.0")
    rows["import_pages"][0].update(algorithm_version="omr-2.1.0")


def algorithms_agree(rows):
    rows["survey_answers"][8].update(algorithm_version="omr-2.2.0")


def time_against_id(rows):
    rows["page_attempts"].append(attempt(3, day=1))


def same_time(rows):
    rows["page_attempts"].append(attempt(3, day=2))


def clock_back_after_recovery(rows):
    """A auditoria sem marca recebe horário anterior à decisão que já a precedia."""
    recovery(rows, "rescan")
    rows["page_attempts"].append(attempt(3, None, day=5, status="geometry"))
    rows["page_attempts"].append(attempt(4, day=3))


def disregarded(rows):
    rows["import_pages"][0].update(disposition="disregarded")


def disregarded_ambiguous(rows):
    later_reading(rows)
    disregarded(rows)


def marked_audit(rows):
    rows["page_attempts"].append(attempt(3, geometry_details=AUDIT))


def marked_audit_after_recovery(rows):
    recovery(rows, "pending")
    rows["page_attempts"].append(attempt(3, day=5, geometry_details=AUDIT))


def unmarked_audit_after_recovery(rows):
    recovery(rows, "rescan")
    rows["page_attempts"].append(attempt(3, day=5))


def only_attempt_after_recovery(rows):
    recovery(rows, "pending")
    original(rows).update(processed_at="2026-01-05T12:00:00")


@pytest.mark.parametrize(
    ("change", "expected"),
    [
        (unchanged, [1]),
        (later_reading, [2]),
        (latest_without_algorithm, []),
        (only_without_algorithm, []),
        (vote_algorithm_differs, []),
        (page_algorithm_differs, []),
        (only_page_algorithm_differs, []),
        (algorithms_agree, [1]),
        (time_against_id, []),
        (same_time, [2]),
        (clock_back_after_recovery, []),
        (disregarded, [1]),
        (disregarded_ambiguous, []),
        (marked_audit, [1]),
        (marked_audit_after_recovery, [1]),
        (unmarked_audit_after_recovery, [1]),
        (only_attempt_after_recovery, []),
    ],
)
def test_reading_provenance(change, expected):
    from satisfaction_domain.historical import build_plan

    manifest, digest, rows = checked_package(package())
    change(rows)
    plan = build_plan(manifest, digest, rows, UNIT)[1]
    assert [r["attempt"] for r in plan["answer_readings"]] == expected
    assert sum(r["source_table"] == "answer_readings" for r in plan["records"]) == 1


def revision(number, state, text=None, classification=None):
    return dict(
        id=number, survey_id=2, at=AT, state=state, text=text, classification=classification
    )


@pytest.mark.parametrize("state", ["removed", "pending"])
def test_legitimate_comment_states(state):
    from satisfaction_domain.historical import build_plan

    def change(rows):
        rows["survey_comments"][0].update(state="dismissed", text=None, classification="elogio")
        rows["comment_revisions"].append(revision(2, state))

    def summary(manifest, _files):
        manifest["summary"].update(transcribed=0)

    raw = checked_package(package(change=change, alter=summary))
    plan = build_plan(*raw, UNIT)[1]
    assert plan["comment_revisions"][-1]["state"] == state


def test_comment_sequence_and_evidence_fixture():
    from satisfaction_domain.historical import build_plan

    plan = build_plan(*checked_package(package(change=evidences)), UNIT)[1]
    assert [(r["version"], r["state"], r["body"]) for r in plan["comment_revisions"]] == [
        (1, "transcribed", "Antes"),
        (2, "pending", None),
        (3, "transcribed", "Teste"),
    ]
    crops = [a["hash"] for a in plan["assets"] if a["page"] == 1 and a["kind"] == "comment"]
    assert len(set(crops)) == 2


@pytest.mark.parametrize(
    "extra",
    [
        revision(5, "invented"),
        revision(5, "transcribed"),
        revision(5, "pending", "texto"),
        revision(5, "transcribed", "x" * 8001),
        revision(5, "transcribed", "Teste", "invented"),
        revision(11, "removed"),
        revision(11, "transcribed", "Outro"),
    ],
)
def test_invalid_comment_history(extra):
    from satisfaction_domain.historical import build_plan

    def change(rows):
        rows["comment_revisions"][0].update(id=10)
        rows["comment_revisions"].append(extra)

    with pytest.raises(ValueError):
        build_plan(*checked_package(package(change=change)), UNIT)


def evidences(rows):
    """SAT-09: histórico de três revisões e dois recortes diferentes na primeira página."""
    image = form(comment=True)
    crop = base64.b64encode(cv2.imencode(".jpg", image[24:96, :160])[1]).decode()
    rows["import_pages"][0].update(comment_crop=crop)
    original(rows).update(comment_crop=crop)
    rows["comment_revisions"][0].update(id=30)
    rows["comment_revisions"] += [
        revision(10, "transcribed", "Antes"),
        revision(20, "pending"),
    ]


if __name__ == "__main__":
    import sys
    from pathlib import Path

    def notebook(rows):
        rows["units"][0].update(
            name="SAT-06 Unidade sintética A", name_key="sat-06 unidade sintética a"
        )

    def homologation(rows):
        notebook(rows)
        evidences(rows)
        name = "Histórica sintética SAT-09"
        rows["survey_campaigns"][0].update(name=name, name_key=name.casefold(), closed_at=None)

    def origin(manifest, _files):
        manifest["provenance"]["origin"]["installation"] = "9" * 32

    if sys.argv[1:] == ["sat09"]:
        # Nome, origem e PDF distintos dos pacotes já homologados.
        packages = {
            "sat09-sintetico.zip": package(
                change=homologation, alter=origin, suffix=b"\n%SAT-09\n%%EOF\n"
            )
        }
    else:
        packages = {f"sat07-sintetico-v{v}.zip": package(v, change=notebook) for v in (1, 2)}
    for name, content in packages.items():
        with Path(name).open("xb") as target:
            target.write(content.getvalue())
