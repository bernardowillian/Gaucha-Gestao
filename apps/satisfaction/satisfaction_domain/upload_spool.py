"""Recebimento incremental de PDFs SAT-05 em diretório temporário privado."""

import hashlib
import unicodedata
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO

from python_multipart import MultipartParser
from python_multipart.exceptions import MultipartParseError
from python_multipart.multipart import parse_options_header

MAX_BODY_BYTES = 95_000_000
MAX_FILES = 40
MAX_HEADER_BYTES = 8192
MAX_HEADER_COUNT = 12
MAX_ORIGINAL_NAME = 255


class UploadError(ValueError):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


@dataclass(frozen=True)
class SpooledPdf:
    path: Path
    size: int
    sha256: bytes
    original_name: str


def original_pdf_name(filename: bytes) -> str:
    name = unicodedata.normalize("NFC", filename.decode("utf-8", errors="replace"))
    name = name.replace("\\", "/").rsplit("/", 1)[-1]
    name = "".join(
        char
        for char in name
        if char not in '<>:"|?*'
        and unicodedata.category(char) not in {"Cc", "Cf", "Cs", "Zl", "Zp"}
    ).strip(" .")
    if len(name) > MAX_ORIGINAL_NAME and name.lower().endswith(".pdf"):
        return name[: MAX_ORIGINAL_NAME - 4].rstrip(" .") + name[-4:]
    return name[:MAX_ORIGINAL_NAME].rstrip(" .") or "documento.pdf"


class UploadSpool:
    def __init__(self, content_type: str, directory: Path, file_limit: int):
        if len(content_type) > MAX_HEADER_BYTES:
            raise UploadError(400, "Cabeçalho de conteúdo inválido.")
        mime, options = parse_options_header(content_type)
        boundary = options.get(b"boundary", b"")
        if mime != b"multipart/form-data" or not 1 <= len(boundary) <= 70:
            raise UploadError(415, "Envie PDFs em multipart/form-data.")
        self.directory = directory
        self.file_limit = file_limit
        self.total = 0
        self.files: list[SpooledPdf] = []
        self.stream: BinaryIO | None = None
        self.finished = False
        self.parser = MultipartParser(
            boundary,
            {
                "on_part_begin": self.part_begin,
                "on_header_field": self.read_field,
                "on_header_value": self.read_value,
                "on_header_end": self.header_end,
                "on_headers_finished": self.headers_finished,
                "on_part_data": self.part_data,
                "on_part_end": self.part_end,
                "on_end": self.end,
            },
        )

    def part_begin(self):
        if len(self.files) >= MAX_FILES:
            raise UploadError(413, "Quantidade de arquivos acima do limite.")
        self.headers: dict[bytes, bytes] = {}
        self.field = bytearray()
        self.value = bytearray()
        self.header_bytes = 0
        self.size = 0
        self.digest = hashlib.sha256()

    def read_header(self, target: bytearray, data: bytes, start: int, end: int):
        self.header_bytes += end - start
        if self.header_bytes > MAX_HEADER_BYTES:
            raise UploadError(413, "Metadados do arquivo acima do limite.")
        target.extend(data[start:end])

    def read_field(self, data, start, end):
        self.read_header(self.field, data, start, end)

    def read_value(self, data, start, end):
        self.read_header(self.value, data, start, end)

    def header_end(self):
        field = bytes(self.field).lower()
        if field in self.headers or len(self.headers) >= MAX_HEADER_COUNT:
            raise UploadError(400, "Cabeçalhos da parte inválidos.")
        self.headers[field] = bytes(self.value)
        self.field.clear()
        self.value.clear()

    def headers_finished(self):
        disposition, options = parse_options_header(self.headers.get(b"content-disposition", b""))
        filename = options.get(b"filename", b"")
        if disposition != b"form-data" or options.get(b"name") != b"files":
            raise UploadError(400, "Parte multipart não reconhecida.")
        if self.headers.get(b"content-type", b"").lower() != b"application/pdf":
            raise UploadError(415, "Tipo de arquivo PDF inválido.")
        self.original_name = original_pdf_name(filename)
        self.path = self.directory / f"{len(self.files) + 1}.pdf"
        self.stream = self.path.open("xb")

    def part_data(self, data, start, end):
        if self.stream is None:
            raise UploadError(400, "Parte multipart sem cabeçalhos válidos.")
        self.size += end - start
        if self.size > self.file_limit:
            raise UploadError(413, "PDF acima do limite efetivo.")
        chunk = memoryview(data)[start:end]
        self.stream.write(chunk)
        self.digest.update(chunk)

    def part_end(self):
        if self.stream is None or not self.size:
            raise UploadError(400, "PDF vazio.")
        self.close()
        self.files.append(
            SpooledPdf(self.path, self.size, self.digest.digest(), self.original_name)
        )

    def end(self):
        self.finished = True

    def write(self, chunk: bytes):
        self.total += len(chunk)
        if self.total > MAX_BODY_BYTES:
            raise UploadError(413, "Corpo da requisição acima do limite.")
        try:
            self.parser.write(chunk)
        except MultipartParseError:
            raise UploadError(400, "Corpo multipart inválido.") from None

    def finish(self) -> list[SpooledPdf]:
        self.parser.finalize()
        if not self.finished or not self.files:
            raise UploadError(400, "Corpo multipart incompleto ou vazio.")
        return self.files

    def close(self):
        if self.stream is not None:
            self.stream.close()
            self.stream = None
