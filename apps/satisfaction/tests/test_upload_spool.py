import hashlib

import pytest

from satisfaction_domain import upload_spool
from satisfaction_domain.upload_spool import UploadError, UploadSpool, original_pdf_name

BOUNDARY = b"SAT05-Sintetico"
CONTENT_TYPE = f"multipart/form-data; boundary={BOUNDARY.decode()}"


def part(payload, name="pesquisa.pdf", content_type=b"application/pdf"):
    return (
        b"--"
        + BOUNDARY
        + b"\r\n"
        + f'Content-Disposition: form-data; name="files"; filename="{name}"\r\n'.encode()
        + b"Content-Type: "
        + content_type
        + b"\r\n\r\n"
        + payload
        + b"\r\n"
    )


def body(*parts):
    return b"".join(parts) + b"--" + BOUNDARY + b"--\r\n"


def test_spools_fragmented_bytes_without_using_the_client_filename(tmp_path):
    content = b"%PDF-1.4\nsintetico\n%%EOF\n"
    spool = UploadSpool(CONTENT_TYPE, tmp_path, 4096)
    try:
        source = body(part(content, "../sintetico.pdf"))
        for start in range(0, len(source), 7):
            spool.write(source[start : start + 7])
        (first,) = spool.finish()
        assert first.path == tmp_path / "1.pdf"
        assert first.path.read_bytes() == content
        assert first.size == len(content)
        assert first.sha256 == hashlib.sha256(content).digest()
        assert first.original_name == "sintetico.pdf"
        assert spool.total == len(source)
    finally:
        spool.close()


@pytest.mark.parametrize(
    ("payload", "file_limit", "status"),
    [
        (body(part(b"abc", "entrada.png", b"image/png")), 10, 415),
        (body(part(b"abc")), 2, 413),
        (body(part(b"")), 10, 400),
        (part(b"abc"), 10, 400),
        (body(*(part(b"x") for _ in range(41))), 10, 413),
    ],
)
def test_rejects_invalid_files_and_boundaries(tmp_path, payload, file_limit, status):
    spool = UploadSpool(CONTENT_TYPE, tmp_path, file_limit)
    try:
        with pytest.raises(UploadError) as rejected:
            spool.write(payload)
            spool.finish()
        assert rejected.value.status == status
    finally:
        spool.close()


def test_aggregate_limit_counts_the_multipart_framing(tmp_path, monkeypatch):
    payload = body(part(b"abc"))
    monkeypatch.setattr(upload_spool, "MAX_BODY_BYTES", len(payload) - 1)
    spool = UploadSpool(CONTENT_TYPE, tmp_path, 10)
    with pytest.raises(UploadError) as rejected:
        spool.write(payload)
    assert rejected.value.status == 413
    assert not list(tmp_path.iterdir())


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        ("Pesquisa de satisfação.pdf", "Pesquisa de satisfação.pdf"),
        ("Pesquisa-ac\u0327a\u0303o.pdf", "Pesquisa-ação.pdf"),
        ("a" * 300 + ".PDF", "a" * 251 + ".PDF"),
        ("../arquivos/Folha\u202e\u0001?.pdf", "Folha.pdf"),
        (r"C:\\Teste\\Folha.pdf", "Folha.pdf"),
        ("../../", "documento.pdf"),
        (" .\u202e ", "documento.pdf"),
    ],
)
def test_original_name_is_sanitized_descriptive_metadata(name, expected):
    assert original_pdf_name(name.encode()) == expected
