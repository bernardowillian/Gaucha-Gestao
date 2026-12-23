"""Projeção SAT-07. Nenhum valor de autoria é inferido da sessão do executor."""

import base64
from collections import Counter, defaultdict
from datetime import UTC, datetime
from uuid import UUID, uuid5

from .campaign_transfer import sha
from .transfer_records import canonical, identity, reconciliation
from .transfer_schema import KEYS


def reading_attempt(page, attempts, candidates, answer):
    """Tentativa que sustenta a leitura vigente, ou None quando a evidência não basta."""
    # O legado escolhe a tentativa pelo ID e grava processed_at na inclusão. Horários que
    # recuam contra a ordem dos IDs não permitem identificar a última nem separar a auditoria.
    times = [datetime.fromisoformat(item["processed_at"]) for item in attempts]
    if times != sorted(times):
        return None
    if page["recovery_state"] not in (None, "automatic"):
        # A releitura de auditoria só ocorre após a primeira decisão de recuperação.
        # Antes dela, a tentativa não depende da marca de auditoria para ser descartada.
        first = datetime.fromisoformat(page["recovery_log"]["events"][0]["at"])
        first = first.astimezone(UTC).replace(tzinfo=None)
        candidates = [
            item for item in candidates if datetime.fromisoformat(item[1]["processed_at"]) < first
        ]
    # Página referenciada ou desconsiderada gera tentativa sem atualizar a leitura.
    if not candidates or (page["disposition"] is not None and len(candidates) > 1):
        return None
    number, attempt = candidates[-1]
    algorithm = attempt["algorithm_version"]
    # O voto guarda o algoritmo da leitura e a página reconhecida também o registra.
    # Cada valor disponível é conferido em separado.
    recorded = [answer["algorithm_version"]]
    if page["status"] == "recognized":
        recorded.append(page["algorithm_version"])
    if not algorithm or any(value and value != algorithm for value in recorded):
        return None
    return number


def build_plan(manifest, digest, rows, unit):
    origin = manifest["provenance"]["origin"]
    namespace = uuid5(UUID(origin["installation"]), f"campaign:{origin['campaign']}")
    research = str(namespace)
    report = reconciliation(rows)
    plan = dict(
        origin=origin,
        manifest=digest,
        provenance=manifest["provenance"],
        format_version=manifest["version"],
        unit_key=rows["units"][0]["name_key"],
        research=rows["survey_campaigns"][0],
        report=report,
        map={},
        assets=[],
        records=[],
    )
    for name in (
        "batches",
        "documents",
        "forms",
        "answers",
        "pages",
        "answer_revisions",
        "comment_revisions",
        "page_decisions",
        "page_attempts",
        "answer_readings",
    ):
        plan[name] = []
    content = {}

    def mapped(table, *key):
        if key == (None,):
            return None
        label = canonical(key).decode()
        value = str(uuid5(namespace, table + ":" + label))
        if table == "survey_campaigns":
            value = research
        if table == "units":
            value = str(unit)
        plan["map"].setdefault(table, {})[label] = value
        return value

    def doc(key):
        return mapped("source_documents", key)

    def batch(key):
        return mapped("import_batches", key)

    def form(key):
        return mapped("surveys", key)

    def asset(key, kind, document, page, size, checksum, indicator=None):
        bucket, ext = (
            ("satisfaction-originals", ".pdf")
            if kind == "pdf"
            else ("satisfaction-history", ".jpg")
        )
        plan["assets"].append(
            dict(
                id=key,
                kind=kind,
                document_id=document,
                page=page,
                bucket=bucket,
                name=key + ext,
                bytes=size,
                hash=checksum,
                indicator=indicator,
            )
        )

    documents = {r["id"]: r for r in rows["source_documents"]}
    forms = {r["id"]: r for r in rows["surveys"]}
    pages = {(r["document_id"], r["page_number"]): r for r in rows["import_pages"]}
    for table, records in rows.items():
        for row in records:
            key = identity(row, KEYS[table])
            rid = mapped(table, *key)
            payload = row.copy()
            survey = forms.get(row.get("survey_id")) if table != "manual_survey_deletions" else None
            if table == "surveys":
                survey = row
            did = survey["source_document_id"] if survey else row.get("document_id")
            if table == "source_documents":
                did = row["id"]
            number = survey["source_page"] if survey else row.get("page_number")
            bid = documents[did]["batch_id"] if did else row.get("batch_id")
            if table == "import_batches":
                bid = row["id"]
            if table == "import_deletions":
                bid = None
                for column, mapper in (
                    ("batch_id", batch),
                    ("batch_id_max", batch),
                    ("document_id_max", doc),
                    ("survey_id_max", form),
                    ("target_id", batch if row["kind"] == "batch" else doc),
                ):
                    if row[column]:
                        mapper(row[column])
            if table == "manual_survey_deletions":
                form(row["survey_id"])
            if table == "import_events":
                for column in (
                    "original_batch_id",
                    "document_id",
                    "moved_document_id",
                    "retired_document_id",
                ):
                    value = row["details"].get(column)
                    if value is not None:
                        if type(value) is not int or not 0 < value < 2**53:
                            raise ValueError("Evento inválido.")
                        (batch if column == "original_batch_id" else doc)(value)
            for column in ("crop", "comment_crop"):
                if not row.get(column):
                    continue
                data = base64.b64decode(row[column], validate=True)
                kind = {
                    "reading_archives": "archive",
                    "answer_readings": "answer",
                    "page_attempts": "attempt",
                }.get(table, "comment")
                aid = str(uuid5(UUID(rid), column))
                content[aid] = data
                asset(aid, kind, doc(did), number, len(data), sha(data), row.get("indicator_code"))
                payload[column] = {"asset": aid, "sha256": sha(data)}
            plan["records"].append(
                dict(
                    id=rid,
                    source_table=table,
                    source_key=key,
                    payload=payload,
                    batch_id=batch(bid),
                    document_id=doc(did),
                    form_id=form(survey["id"]) if survey else None,
                )
            )
    for r in rows["import_batches"]:
        plan["batches"].append({**r, "id": batch(r["id"])})
    for r in documents.values():
        key = doc(r["id"])
        filename = f"pdf/{r['id']}.pdf"
        asset(key, "pdf", key, None, manifest["files"][filename]["size"], r["sha256"])
        content[key] = filename
        plan["documents"].append(
            dict(
                id=key,
                batch_id=batch(r["batch_id"]),
                original_name=r["original_name"],
                received_at=r["received_at"],
            )
        )
    for r in rows["import_pages"]:
        did = r["document_id"]
        for version, event in enumerate((r["recovery_log"] or {}).get("events", []), 1):
            plan["page_decisions"].append(
                dict(
                    document_id=doc(did),
                    page_number=r["page_number"],
                    version=version,
                    request_id=event["request_id"],
                    action=event["action"],
                    justification=event.get("justification") or None,
                    details={"legacy": event},
                    decided_at=event["at"],
                )
            )
        raster = r["raster_sha256"]
        plan["pages"].append(
            dict(
                document_id=doc(did),
                batch_id=batch(documents[did]["batch_id"]),
                page_number=r["page_number"],
                status=r["status"],
                disposition=r["disposition"],
                recovery_state=None if r["recovery_state"] == "automatic" else r["recovery_state"],
                recovery_version=len((r["recovery_log"] or {}).get("events", [])),
                comment_possible=r["comment_status"] == "possible",
                reason_code=r["reason_code"],
                raster_sha256="\\x" + raster if raster else None,
            )
        )
    for r in forms.values():
        did, num = r["source_document_id"], r["source_page"]
        plan["forms"].append(
            dict(
                id=form(r["id"]),
                batch_id=batch(r["batch_id"]),
                document_id=doc(did),
                page_number=num,
                created_at=r["created_at"],
                missing_page=did is not None and (did, num) not in pages,
            )
        )
    plan["published"] = sorted(form(fid) for fid in report["published"])
    revisions = Counter()
    for r in sorted(rows["review_decisions"], key=lambda x: x["id"]):
        k = r["survey_id"], r["indicator_code"]
        revisions[k] += 1
        plan["answer_revisions"].append(
            dict(
                form_id=form(k[0]),
                indicator=k[1],
                version=revisions[k] + 1,
                previous_state=r["previous_state"],
                previous_option=r["previous_option"],
                state=r["state"],
                final_option=r["option"],
                decided_at=r["decided_at"],
            )
        )
    answers = {}
    for r in rows["survey_answers"]:
        k = r["survey_id"], r["indicator_code"]
        answers[k] = r
        plan["answers"].append(
            dict(
                form_id=form(k[0]),
                indicator=k[1],
                state=r["state"],
                final_option=r["final_option"],
                version=revisions[k] + 1,
            )
        )
    history = defaultdict(list)
    for r in sorted(rows["comment_revisions"], key=lambda x: x["id"]):
        history[r["survey_id"]].append(r)
    for c in rows["survey_comments"]:
        fid = c["survey_id"]
        if history[fid]:
            last = history[fid][-1]
            current = "transcribed" if last["state"] == "transcribed" else "dismissed"
            if (current, last["text"]) != (c["state"], c["text"]):
                raise ValueError("Histórico de comentário divergente.")
        versions = history[fid] or [{**c, "at": c["updated_at"]}]
        for i, r in enumerate(versions, 1):
            plan["comment_revisions"].append(
                dict(
                    form_id=form(fid),
                    version=i,
                    state=r["state"],
                    body=r["text"],
                    detected=c["detected"],
                    decided_at=r["at"],
                )
            )
    attempts = defaultdict(list)
    candidates = defaultdict(list)
    for r in sorted(rows["page_attempts"], key=lambda x: x["id"]):
        k = r["document_id"], r["page_number"]
        attempts[k].append(r)
        number = len(attempts[k])
        audit = "recovery_audit_rows" in (r["geometry_details"] or {})
        if r["status"] == "recognized" and not audit:
            candidates[k].append((number, r))
        if r["algorithm_version"]:
            plan["page_attempts"].append(
                dict(
                    document_id=doc(k[0]),
                    page_number=k[1],
                    attempt=number,
                    status=r["status"],
                    algorithm_version=r["algorithm_version"],
                    reason_code=r["reason_code"],
                    processed_at=r["processed_at"],
                    evidence={"source": mapped("page_attempts", r["id"])},
                )
            )
    for r in rows["answer_readings"]:
        s = forms[r["survey_id"]]
        k = s["source_document_id"], s["source_page"]
        answer = answers[s["id"], r["indicator_code"]]
        number = (
            reading_attempt(pages[k], attempts[k], candidates[k], answer) if k in pages else None
        )
        if number is None:
            continue  # A leitura sem vínculo inequívoco permanece íntegra em records.
        option = answer["automatic_option"]
        plan["answer_readings"].append(
            dict(
                form_id=form(s["id"]),
                indicator=r["indicator_code"],
                attempt=number,
                document_id=doc(k[0]),
                page_number=k[1],
                automatic_state=r["automatic_state"],
                automatic_option=option if r["automatic_state"] == "valid" else None,
                suggested_option=option,
                confirmed_marks=r["confirmed_options"] or [],
                rule=r["rule"],
                reason_code=r["reason_code"],
                evidence={k: v for k, v in r.items() if k != "crop"},
            )
        )
    return research, plan, content
