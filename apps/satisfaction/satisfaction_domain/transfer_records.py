"""Validação sem ORM do contrato de transfer_records.py (gaucha-satisfacao aee5f9b)."""

import base64
import json
import math
import re
import unicodedata
from collections import Counter
from datetime import date, datetime
from uuid import UUID

from .catalog import ANSWER_STATES, INDICATORS, OPTIONS
from .omr import BEST_MARKED_RULE, PROFILES
from .statistics import summarize
from .transfer_schema import COLUMNS, KEYS, LINKS

CATALOG = {
    "options": list(OPTIONS.items()),
    "models": [profile.version for profile in PROFILES],
    "rule": BEST_MARKED_RULE,
}
# JSON normaliza tuplas para listas.
CATALOG["options"] = [list(option) for option in CATALOG["options"]]
RECOVERY_COLUMNS = {"recovery_state", "recovery_log", "recovery_retry"}


def canonical(value):
    return json.dumps(
        value, ensure_ascii=True, allow_nan=False, sort_keys=True, separators=(",", ":")
    ).encode("ascii")


def name_key(name):
    return " ".join(unicodedata.normalize("NFKC", name).split()).casefold()


def typed(table, key, value):
    kind, length, nullable = COLUMNS[table][key]
    if value is None and nullable:
        return
    if kind == "JSON":
        expected = list if key in ("features", "detected_options", "confirmed_options") else dict
        if isinstance(value, expected):
            canonical(value)
            return
    if kind == "Boolean" and type(value) is bool:
        return
    if kind == "Integer" and type(value) is int and abs(value) < 2**53:
        if key not in KEYS[table] or value > 0 or (table == "companies" and value == -1):
            return
    if kind == "Float" and type(value) in (int, float) and math.isfinite(value):
        return
    if isinstance(value, str) and "\x00" not in value:
        value.encode()
        if kind in ("Text", "String") and (not length or len(value) <= length):
            return
        if kind in ("Date", "DateTime"):
            parsed = (datetime if kind == "DateTime" else date).fromisoformat(value)
            if parsed.isoformat() == value and getattr(parsed, "tzinfo", None) is None:
                return
        if kind == "LargeBinary" and 0 < len(value) <= 4 * 1024**2:
            base64.b64decode(value, validate=True)
            return
    raise ValueError(f"Campo inválido em {table}.{key}")


def identity(row, keys):
    return tuple(row[k] for k in keys)


def unique(records, keys):
    values = {identity(r, keys) for r in records}
    if len(values) != len(records):
        raise ValueError("Identificador repetido.")
    return values


def parse_records(data, *, recovery=False):
    if not isinstance(data, dict) or data.keys() != COLUMNS.keys():
        raise ValueError("Estrutura incompatível.")
    for name, columns in COLUMNS.items():
        keys = set(columns)
        if name == "import_pages" and not recovery:
            keys -= RECOVERY_COLUMNS
        if not isinstance(data[name], list):
            raise ValueError("Tabela inválida.")
        for row in data[name]:
            if not isinstance(row, dict) or row.keys() != keys:
                raise ValueError(f"Colunas incompatíveis em {name}.")
            for key, value in row.items():
                typed(name, key, value)
            if name == "import_pages" and not recovery:
                row.update(recovery_state=None, recovery_log=None, recovery_retry=False)
        unique(data[name], KEYS[name])
    for table, keys, parent, remote in LINKS:
        references = {identity(row, remote) for row in data[parent]}
        for row in data[table]:
            link = identity(row, keys)
            if None not in link and link not in references:
                raise ValueError(f"Vínculo inválido em {table}.")
    validate_scope(data)
    return data


def row_for(rows, table):
    (row,) = rows[table]
    return row


def validate_scope(rows):
    company = row_for(rows, "companies")
    unit = row_for(rows, "units")
    campaign = row_for(rows, "survey_campaigns")
    if company["id"] == -1:
        if company["name_key"] != ":gaucha:unidades:":
            raise ValueError("Cadastro interno de empresa inconsistente.")
    elif not company["name"] or not company["name_key"]:
        raise ValueError("Cadastro histórico de empresa inválido.")
    for row in (unit, campaign):
        if not row["name_key"] or row["name_key"] != name_key(row["name"]):
            raise ValueError("Nome de origem inconsistente.")
    if unit["company_id"] != company["id"] or campaign["unit_id"] != unit["id"]:
        raise ValueError("Vínculo da unidade de origem inconsistente.")
    indicators = sorted(rows["survey_indicators"], key=lambda row: row["position"])
    if [r["position"] for r in indicators] != list(range(1, 9)):
        raise ValueError("Posições incompatíveis.")
    if [(row["code"], row["label"]) for row in indicators] != list(INDICATORS):
        raise ValueError("Catálogo de critérios incompatível.")
    for name in ("import_batches", "surveys", "import_deletions", "manual_survey_deletions"):
        for row in rows[name]:
            if row["campaign_id"] != campaign["id"]:
                raise ValueError("Há registros de outra pesquisa.")
            if "unit_id" in row and row["unit_id"] != unit["id"]:
                raise ValueError("Há registros de outra unidade.")
    batches = rows["import_batches"]
    if any(row["status"] in ("queued", "processing") for row in batches) or any(
        row["status"] == "queued" for row in rows["import_pages"]
    ):
        raise ValueError("Aguarde os lotes e as páginas em processamento.")
    if campaign["last_batch_number"] < max((row["number"] for row in batches), default=0):
        raise ValueError("Sequência de lotes inconsistente.")
    answered = Counter(row["survey_id"] for row in rows["survey_answers"])
    if any(answered[row["id"]] != len(INDICATORS) for row in rows["surveys"]):
        raise ValueError("Cada formulário deve ter os oito critérios.")
    pages = {(row["document_id"], row["page_number"]) for row in rows["import_pages"]}
    documents = {row["id"]: row for row in rows["source_documents"]}
    for row in rows["surveys"]:
        document = documents.get(row["source_document_id"])
        if row["source_document_id"] is not None and (
            not document
            or (
                document["byte_size"] is not None
                and (row["source_document_id"], row["source_page"]) not in pages
            )
        ):
            raise ValueError("Formulário sem página de origem.")
    forms = {row["id"]: row for row in rows["surveys"]}
    form_pages = {(row["source_document_id"], row["source_page"]) for row in forms.values()}
    for row in rows["import_pages"]:
        state, log = row["recovery_state"], row["recovery_log"]
        if row["recovery_retry"]:
            raise ValueError("Aguarde a releitura da página recuperada.")
        if state is None and log is None:
            continue
        if (
            state not in ("pending", "recovered", "rescan", "automatic")
            or not isinstance(log, dict)
            or not isinstance(log.get("events"), list)
            or not log["events"]
            or any(
                not isinstance(event, dict) or not {"action", "at", "request_id"} <= event.keys()
                for event in log["events"]
            )
            or (
                state == "recovered"
                and (
                    (row["document_id"], row["page_number"]) not in form_pages
                    or row["disposition"] is not None
                    or row["status"] not in ("geometry", "failed")
                )
            )
        ):
            raise ValueError("Histórico ou estado de recuperação incompatível.")
        requests = set()
        for event in log["events"]:
            request = UUID(event["request_id"])
            if (
                request in requests
                or event["action"] not in ("save", "undo", "rescan", "pending", "disregard")
                or datetime.fromisoformat(event["at"]).tzinfo is None
            ):
                raise ValueError("Evento de recuperação inválido.")
            requests.add(request)
            if event["action"] == "save":
                codes = {code for code, _ in INDICATORS}
                if (
                    event.get("rule") != BEST_MARKED_RULE
                    or event.get("evidence") != "original_pdf"
                    or set(event.get("marks", {})) != codes
                    or set(event.get("selected", {})) != codes
                ):
                    raise ValueError("Decisão de recuperação incompleta.")
                for code in codes:
                    marks = event["marks"][code]
                    if marks != [opt for opt in OPTIONS if opt in marks] or event["selected"][
                        code
                    ] != (marks[0] if marks else None):
                        raise ValueError("Marcas de recuperação inválidas.")
        if state == "recovered" and log["events"][-1]["action"] != "save":
            raise ValueError("Recuperação sem decisão final.")
    attempts = {row["id"]: row for row in rows["page_attempts"]}
    for row in rows["reading_archives"]:
        if row["attempt_id"] is not None:
            attempt = attempts.get(row["attempt_id"])
            form = forms.get(row["survey_id"])
            if (
                not attempt
                or not form
                or (attempt["document_id"], attempt["page_number"])
                != (form["source_document_id"], form["source_page"])
            ):
                raise ValueError("Leitura arquivada vinculada à tentativa de outra página.")
    documents = {row["id"]: row["sha256"] for row in rows["source_documents"]}
    if any(
        documents.get(row["document_id"]) != row["sha256"] for row in rows["document_fingerprints"]
    ):
        raise ValueError("Impressão digital de PDF inconsistente.")
    labels = {
        "almoco": "Almoço",
        "jantar": "Jantar",
        "cafe_manha": "Café da manhã",
        "outro": "Outro",
    }
    if any(labels.get(r["code"]) != r["label"] for r in rows["service_types"]):
        raise ValueError("Serviço histórico inválido.")
    services = {row["service_code"] for row in batches + rows["surveys"]} - {None}
    if services != {row["code"] for row in rows["service_types"]}:
        raise ValueError("Catálogo histórico de serviços inconsistente.")
    profiles = [
        row["profile"]
        for name in ("import_pages", "page_attempts")
        for row in rows[name]
        if row["profile"] is not None
    ]
    if any(
        not isinstance(profile, dict) or profile.get("version") not in CATALOG["models"]
        for profile in profiles
    ):
        raise ValueError("Modelo de formulário incompatível.")
    if any(row["rule"] not in (None, BEST_MARKED_RULE) for row in rows["answer_readings"]):
        raise ValueError("Regra de leitura incompatível.")

    unique(indicators, ("position",))
    unique(batches, ("number",))
    unique(rows["source_documents"], ("sha256",))
    unique(
        [r for r in forms.values() if r["batch_id"] is not None],
        ("source_document_id", "source_page"),
    )
    if date.fromisoformat(campaign["reference_date"]).day != 1 or any(
        b["status"] not in ("completed", "failed") or b["number"] <= 0 for b in batches
    ):
        raise ValueError("Competência ou lote inválido.")
    for page in rows["import_pages"]:
        if page["raster_sha256"] is not None and not re.fullmatch(
            "[0-9a-f]{64}", page["raster_sha256"]
        ):
            raise ValueError("Hash de raster inválido.")
        if page["status"] not in ("recognized", "geometry", "failed") or page[
            "disposition"
        ] not in (None, "reference", "disregarded"):
            raise ValueError("Página inválida.")
    for r in forms.values():
        source = (r["source_document_id"], r["source_page"], r["batch_id"])
        if source != (None, None, None) and (None in source or source[1] <= 0):
            raise ValueError("Origem incompleta.")
    for r in rows["survey_answers"]:
        if (
            r["state"] not in ANSWER_STATES
            or (r["state"] == "valid") != (r["final_option"] is not None)
            or any(
                r[k] is not None and r[k] not in OPTIONS
                for k in ("automatic_option", "final_option")
            )
        ):
            raise ValueError("Resposta inválida.")
    for r in rows["answer_readings"]:
        if r["automatic_state"] not in ANSWER_STATES or any(
            v not in OPTIONS for v in r["detected_options"] + (r["confirmed_options"] or [])
        ):
            raise ValueError("Leitura inválida.")
    voted = {
        (r["survey_id"], r["indicator_code"]): (r["state"], r["final_option"])
        for r in rows["survey_answers"]
    }
    actions = {
        "choose": "valid",
        "accept": "valid",
        "exclude": "excluded",
        "blank": "blank",
        "pending": "pending",
    }
    reviewed = {}
    for r in sorted(rows["review_decisions"], key=lambda item: item["id"]):
        k = r["survey_id"], r["indicator_code"]
        if actions.get(r["action"]) != r["state"] or (
            k in reviewed and reviewed[k] != (r["previous_state"], r["previous_option"])
        ):
            raise ValueError("Sequência de revisão divergente.")
        reviewed[k] = r["state"], r["option"]
        for state, option in (("state", "option"), ("previous_state", "previous_option")):
            if (
                r[state] not in ANSWER_STATES
                or (r[state] == "valid") != (r[option] is not None)
                or (r[option] is not None and r[option] not in OPTIONS)
            ):
                raise ValueError("Revisão inválida.")
    if any(voted[k] != v for k, v in reviewed.items()):
        raise ValueError("Voto divergente da revisão.")
    by_page = {(r["source_document_id"], r["source_page"]): r["id"] for r in forms.values()}
    for page in rows["import_pages"]:
        if page["recovery_state"] == "recovered":
            fid = by_page[page["document_id"], page["page_number"]]
            for code, option in page["recovery_log"]["events"][-1]["selected"].items():
                if voted[fid, code] != ("valid" if option else "blank", option):
                    raise ValueError("Voto divergente da recuperação.")
    for table, states in (
        ("survey_comments", ("dismissed", "transcribed")),
        ("comment_revisions", ("dismissed", "transcribed", "removed", "pending")),
    ):
        for r in rows[table]:
            if (
                r["state"] not in states
                or (r["state"] == "transcribed") != (r["text"] is not None)
                or (r["text"] is not None and not 1 <= len(r["text"]) <= 8000)
                or r["classification"] not in (None, "elogio", "reclamacao", "sugestao")
            ):
                raise ValueError("Comentário inválido.")
    if any(r["kind"] not in ("batch", "document") for r in rows["import_deletions"]):
        raise ValueError("Recibo inválido.")


def reconciliation(rows):
    batches = {r["id"]: r for r in rows["import_batches"]}
    pages = {(r["document_id"], r["page_number"]): r for r in rows["import_pages"]}
    comments = {r["survey_id"]: r["state"] for r in rows["survey_comments"]}
    latest = {
        r["survey_id"]: r["state"] for r in sorted(rows["comment_revisions"], key=lambda r: r["id"])
    }
    published = []
    pending = 0
    for form in rows["surveys"]:
        fid = form["id"]
        batch = batches.get(form["batch_id"])
        page = pages.get((form["source_document_id"], form["source_page"]))
        if batch is None:
            published.append(fid)
        elif page is None:
            if batch["created_at"] is None:
                published.append(fid)
        elif batch["status"] == "completed" and page["disposition"] is None:
            recognized = page["status"] == "recognized"
            recovered = page["recovery_state"] == "recovered"
            if recognized or recovered:
                published.append(fid)
            if (recognized and page["comment_status"] == "possible" and fid not in comments) or (
                recovered and latest.get(fid) == "pending"
            ):
                pending += 1
    selected = set(published)
    groups = {code: [] for code, _ in INDICATORS}
    for answer in rows["survey_answers"]:
        if answer["survey_id"] in selected:
            groups[answer["indicator_code"]].append((answer["state"], answer["final_option"], 1))
    total = summarize(item for group in groups.values() for item in group)
    return {
        "summary": dict(
            forms=len(rows["surveys"]),
            published_forms=len(selected),
            batches=len(batches),
            pdfs=len(rows["source_documents"]),
            valid=total.valid,
            blank=total.blank,
            pending=total.pending,
            transcribed=list(comments.values()).count("transcribed"),
            comment_pending=pending,
        ),
        "published": sorted(selected),
        "criteria": {k: summarize(v).model_dump() for k, v in groups.items()},
        "total": total.model_dump(),
        "counts": {k: len(v) for k, v in rows.items()},
    }
