"""Leitura ZIP v1/v2 baseada em gaucha-satisfacao aee5f9b, sem extração de caminhos."""

import base64
import hashlib
import json
import os
import re
import stat
import struct
from collections import defaultdict
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZIP_STORED, ZipFile

from .historical_jpeg import check_jpegs
from .import_limits import MIB
from .isolated_pdf import PDF_BYTES, read_isolated
from .transfer_records import CATALOG, canonical, parse_records, reconciliation, row_for

FORMAT = "gaucha-pesquisa"
VERSION = 1
RECORD_SCHEMA = "04.6"
RECOVERY_SCHEMA = "page-recovery"
MAX_PACKAGE = 2 * 1024 * MIB
MAX_METADATA = 96 * MIB
MAX_MANIFEST = 2 * MIB
MAX_PDF = PDF_BYTES
MAX_ENTRIES = 4096
PDF_NAME = re.compile(r"pdf/[1-9][0-9]{0,15}\.pdf")
UUID_HEX = re.compile(r"[0-9a-f]{32}")
SHA = re.compile(r"[0-9a-f]{64}")
ENGINE = re.compile(r"omr-[A-Za-z0-9.-]{1,36}")
STABLE = {"omr-2.2.0", "omr-2.1.0", "omr-2.0.0", "omr-1.0.0"}
EOCD = struct.Struct("<4s4H2LH")
LOCAL_HEADER = struct.Struct("<4s5H3L2H")


def sha(data):
    return hashlib.sha256(data).hexdigest()


def copy_file(source, output, limit):
    digest = hashlib.sha256()
    size = 0
    while chunk := source.read(MIB):
        size += len(chunk)
        if size > limit:
            raise ValueError("Arquivo acima do limite da transferência.")
        digest.update(chunk)
        output.write(chunk)
    return {"sha256": digest.hexdigest(), "size": size}


def observed_engines(rows):
    versions = {
        row["algorithm_version"]
        for name in ("import_pages", "page_attempts", "survey_answers")
        for row in rows[name]
        if row["algorithm_version"]
    }
    return sorted(versions)


def unique_fields(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("O pacote repete campos no JSON.")
    return result


def reject_constant(_value):
    raise ValueError("Número inválido no JSON.")


def read_json(data):
    return json.loads(data, object_pairs_hook=unique_fields, parse_constant=reject_constant)


def check_zip_directory(source):
    length = source.seek(0, os.SEEK_END)
    if not EOCD.size <= length <= MAX_PACKAGE:
        raise ValueError("Tamanho de pacote inválido.")
    source.seek(-EOCD.size, os.SEEK_END)
    signature, disk, central_disk, disk_count, count, size, start, comment = EOCD.unpack(
        source.read()
    )
    if (
        signature != b"PK\x05\x06"
        or disk
        or central_disk
        or comment
        or disk_count != count
        or not 2 <= count <= MAX_ENTRIES
        or size > MIB
        or start + size + EOCD.size != length
    ):
        raise ValueError("Diretório ZIP inválido ou fora dos limites.")
    source.seek(0)
    return length, count, start


def members_for(source):
    length, count, directory_offset = check_zip_directory(source)
    with ZipFile(source) as archive:
        members = {}
        next_offset = 0
        for info in sorted(archive.infolist(), key=lambda item: item.header_offset):
            name = info.orig_filename
            if (
                name in members
                or name != info.filename
                or (name not in ("manifest.json", "records.json") and not PDF_NAME.fullmatch(name))
                or info.compress_type != ZIP_STORED
                or info.flag_bits
                or info.extra
                or info.comment
                or stat.S_IFMT(info.external_attr >> 16) not in (0, stat.S_IFREG)
                or info.compress_size != info.file_size
            ):
                raise ValueError("O ZIP contém um arquivo ou método de armazenamento inesperado.")
            limit = {"manifest.json": MAX_MANIFEST, "records.json": MAX_METADATA}.get(name, MAX_PDF)
            if not 0 < info.file_size <= limit:
                raise ValueError("Tamanho de arquivo inválido.")
            if info.header_offset != next_offset:
                raise ValueError("O ZIP contém dados fora do inventário.")
            source.seek(next_offset)
            fields = LOCAL_HEADER.unpack(source.read(LOCAL_HEADER.size))
            signature, _, flags, method, _, _, crc, packed, unpacked, name_size, extra = fields
            if (
                signature != b"PK\x03\x04"
                or flags
                or method != ZIP_STORED
                or extra
                or crc != info.CRC
                or packed != info.file_size
                or unpacked != packed
                or name_size != len(name)
                or source.read(name_size) != name.encode("ascii")
            ):
                raise ValueError("Cabeçalho de arquivo ZIP inconsistente.")
            next_offset += LOCAL_HEADER.size + name_size + packed
            members[name] = info.file_size
        if (
            next_offset != directory_offset
            or len(members) != count
            or sum(members.values()) > length
            or not {"manifest.json", "records.json"} <= members.keys()
        ):
            raise ValueError("Inventário ZIP inconsistente.")
        return members


def validate_provenance(info):
    if set(info) != {"origin", "exporter", "producer_omr", "observed_omr", "experimental"}:
        raise ValueError("Proveniência inválida.")
    for key in ("origin", "exporter"):
        item = info[key]
        if (
            set(item) != {"installation", "campaign"}
            or not UUID_HEX.fullmatch(item["installation"])
            or type(item["campaign"]) is not int
            or not 0 < item["campaign"] < 2**53
        ):
            raise ValueError("Identidade de origem inválida.")
    versions = info["observed_omr"]
    if not isinstance(versions, list) or not all(
        version is None or ENGINE.fullmatch(version)
        for version in [info["producer_omr"], *versions]
    ):
        raise ValueError("Versões do OMR de origem inválidas.")
    if not isinstance(info["experimental"], bool) or (
        not info["experimental"]
        and any(version not in STABLE for version in [info["producer_omr"], *versions])
    ):
        raise ValueError("Situação de homologação inconsistente.")


def read_manifest(archive, members):
    data = archive.read("manifest.json")
    manifest = read_json(data)
    if (
        manifest["format"] != FORMAT
        or type(manifest["version"]) is not int
        or (manifest["version"], manifest["record_schema"])
        not in ((VERSION, RECORD_SCHEMA), (2, RECOVERY_SCHEMA))
    ):
        raise ValueError("Versão do pacote incompatível com esta instalação.")
    if set(manifest) != {
        "format",
        "version",
        "record_schema",
        "catalog",
        "provenance",
        "summary",
        "files",
    }:
        raise ValueError("Campos de manifesto inesperados.")
    if manifest["catalog"] != CATALOG:
        raise ValueError("Critérios, opções ou modelos do pacote incompatíveis.")
    validate_provenance(manifest["provenance"])
    files = manifest["files"]
    if not isinstance(files, dict) or files.keys() != members.keys() - {"manifest.json"}:
        raise ValueError("Arquivo ausente ou inesperado no manifesto.")
    for name, entry in files.items():
        if (
            set(entry) != {"size", "sha256"}
            or type(entry["size"]) is not int
            or members[name] != entry["size"]
            or not SHA.fullmatch(entry["sha256"])
        ):
            raise ValueError("Inventário de integridade inválido.")
    return manifest, sha(canonical(manifest))


def checked_package(source):
    members = members_for(source)
    with ZipFile(source) as archive:
        manifest, digest = read_manifest(archive, members)
        files = manifest["files"]
        data = archive.read("records.json")
        if sha(data) != files["records.json"]["sha256"]:
            raise ValueError("O hash dos registros não confere.")
        rows = parse_records(read_json(data), recovery=manifest["version"] == 2)
        campaign = row_for(rows, "survey_campaigns")
        if campaign["id"] != manifest["provenance"]["exporter"]["campaign"]:
            raise ValueError("A pesquisa não corresponde à proveniência.")
        if observed_engines(rows) != manifest["provenance"]["observed_omr"]:
            raise ValueError("Inventário de versões do OMR inconsistente.")
        names = {f"pdf/{row['id']}.pdf" for row in rows["source_documents"]}
        if names != files.keys() - {"records.json"}:
            raise ValueError("A lista de PDFs não corresponde aos documentos da pesquisa.")
        pages = defaultdict(list)
        form_pages = defaultdict(list)
        for row in rows["import_pages"]:
            pages[row["document_id"]].append(row["page_number"])
        for row in rows["surveys"]:
            if row["source_document_id"] is not None:
                form_pages[row["source_document_id"]].append(row["source_page"])
        for row in rows["source_documents"]:
            name = f"pdf/{row['id']}.pdf"
            entry = files[name]
            if entry["sha256"] != row["sha256"] or row["byte_size"] not in (None, entry["size"]):
                raise ValueError("PDF incompatível com o cadastro de origem.")
        check_jpegs(
            [
                base64.b64decode(row[key], validate=True)
                for records in rows.values()
                for row in records
                for key in ("crop", "comment_crop")
                if row.get(key)
            ]
        )
        actual = reconciliation(rows)["summary"]
        if canonical(actual) != canonical(manifest["summary"]):
            raise ValueError("Quantitativos do manifesto não conferem.")
        if names:
            with TemporaryDirectory() as tmp:
                temporary = Path(tmp) / "original.pdf"
                for row in rows["source_documents"]:
                    name = f"pdf/{row['id']}.pdf"
                    with archive.open(name) as original, temporary.open("wb") as output:
                        actual = copy_file(original, output, MAX_PDF)
                    if actual != files[name]:
                        raise ValueError("O hash de um PDF não confere.")
                    count = read_isolated(temporary, 0).get("pages")
                    doc_id = row["id"]
                    if (
                        not count
                        or max([*pages[doc_id], *form_pages[doc_id]], default=0) > count
                        or (row["byte_size"] is not None and len(pages[doc_id]) != count)
                    ):
                        raise ValueError(
                            "Um PDF está ilegível ou suas páginas não correspondem aos registros."
                        )
    return manifest, digest, rows
