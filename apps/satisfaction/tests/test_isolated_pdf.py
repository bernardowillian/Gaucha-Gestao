import base64
import json
import os
import signal
import subprocess
import sys
from pathlib import Path

import pytest

from satisfaction_domain import isolated_pdf
from satisfaction_domain.catalog import INDICATORS
from satisfaction_domain.omr_engine import HYBRID_VERSION

from synthetic_pdf import BLUE, form, pdf_bytes

linux = pytest.mark.skipif(sys.platform != "linux", reason="O confinamento exige Linux.")


@linux
@pytest.mark.parametrize("mono", [False, True])
def test_isolated_omr_reads_synthetic_model(tmp_path, monkeypatch, mono):
    from satisfaction_domain.pdf_process import run

    source = tmp_path / "entrada.pdf"
    source.write_bytes(pdf_bytes([form([(0, 0, BLUE, "x")], mono=mono, comment=True)]))
    assert isolated_pdf.read_isolated(source, 0) == {"pages": 1}

    result = isolated_pdf.read_isolated(source, 1)
    assert result["algorithm_version"] == HYBRID_VERSION
    assert len(result["raster_sha256"]) == 64
    assert len(result["rows"]) == len(INDICATORS) == 8
    assert result["rows"][0]["suggested"] == "muito_satisfeito"
    assert result["rows"][0]["state"] == "valid"
    assert all(row["state"] == "blank" for row in result["rows"][1:])
    assert result["comment_status"] == ("none" if mono else "possible")
    monkeypatch.setenv("GAUCHA_OMR_ENGINE", HYBRID_VERSION)
    assert result == json.loads(json.dumps(run(source, 1), allow_nan=False))


@linux
def test_preflight_checks_the_trailer_and_dimensions_of_every_page(tmp_path):
    source = tmp_path / "entrada.pdf"
    fixture = pdf_bytes([form(), form()])
    source.write_bytes(fixture[: fixture.rindex(b"%%EOF")])
    assert isolated_pdf.read_isolated(source, 0)["reason_code"] == "truncated"
    source.write_bytes(b"Texto comum\n%%EOF\n")
    assert "error" in isolated_pdf.read_isolated(source, 0)
    source.write_bytes(pdf_bytes([form(), form()], sizes=[(600, 800), (35, 800)]))
    assert isolated_pdf.read_isolated(source, 0)["reason_code"] == "render"


@linux
def test_isolated_evidence_can_be_returned_as_png(tmp_path):
    source = tmp_path / "entrada.pdf"
    source.write_bytes(pdf_bytes([form(comment=True)]))
    result = isolated_pdf.read_isolated(source, 1, png_evidence=True)
    assert base64.b64decode(result["rows"][0]["crop"], validate=True).startswith(
        b"\x89PNG\r\n\x1a\n"
    )
    assert base64.b64decode(result["comment_crop"], validate=True).startswith(b"\x89PNG\r\n\x1a\n")


PROBE = """
import json, mmap, os, resource, socket, sys
from pathlib import Path
from satisfaction_domain.isolated_pdf import confine, MEMORY_BYTES, OUTPUT_BYTES

allowed, private = map(Path, sys.argv[1:3])
resource.setrlimit(resource.RLIMIT_CPU, (1, 1))
confine(allowed)
if sys.argv[3] == "cpu":
    while True:
        pass

def rejects(call, errors):
    try:
        call()
    except errors:
        return True
    return False

assert allowed.read_bytes() == b"PDF de teste"
assert rejects(private.read_bytes, PermissionError)
assert rejects(lambda: allowed.write_bytes(b"mudanca"), PermissionError)
assert rejects(lambda: socket.socket(socket.AF_INET), PermissionError)
assert rejects(lambda: socket.socket(socket.AF_INET6), PermissionError)
assert rejects(lambda: socket.socket(socket.AF_UNIX), PermissionError)
assert rejects(os.fork, PermissionError)
assert rejects(lambda: mmap.mmap(-1, MEMORY_BYTES), OSError)
os.lseek(sys.stdout.fileno(), OUTPUT_BYTES, os.SEEK_SET)
assert rejects(lambda: os.write(sys.stdout.fileno(), b"x"), OSError)
os.lseek(sys.stdout.fileno(), 0, os.SEEK_SET)
print(json.dumps({"checked": True}))
"""


@linux
def test_kernel_restricts_files_network_processes_and_resources(tmp_path):
    source = tmp_path / "entrada.pdf"
    private = tmp_path / "orquestrador.txt"
    source.write_bytes(b"PDF de teste")
    private.write_bytes(b"Segredo sintetico")
    command = [sys.executable, "-B", "-c", PROBE, str(source), str(private)]
    cwd = Path(isolated_pdf.__file__).resolve().parent.parent
    with (tmp_path / "ipc").open("w+b") as ipc:
        subprocess.run([*command, "caps"], cwd=cwd, stdout=ipc, timeout=5, check=True)
        ipc.seek(0)
        assert json.load(ipc) == {"checked": True}
    killed = subprocess.run([*command, "cpu"], cwd=cwd, timeout=5, check=False)
    assert killed.returncode == -signal.SIGKILL
    assert source.read_bytes() == b"PDF de teste"


@linux
def test_runner_scopes_environment_file_descriptors_and_wall_time(tmp_path, monkeypatch):
    source = tmp_path / "entrada.pdf"
    source.write_bytes(b"PDF de teste")
    child = tmp_path / "child.py"
    monkeypatch.setattr(isolated_pdf, "MODULE", child)
    monkeypatch.setenv("SAT05_TEST_SECRET", "segredo-sintetico")
    with source.open("rb") as fd:
        os.set_inheritable(fd.fileno(), True)
        child.write_text(
            "import errno, os\n"
            "assert 'SAT05_TEST_SECRET' not in os.environ\n"
            "try:\n"
            f"    os.fstat({fd.fileno()})\n"
            "except OSError as error:\n"
            "    assert error.errno == errno.EBADF\n"
            "else:\n"
            "    raise AssertionError('herdou descritor')\n"
            "print('{\"checked\": true}')\n",
            encoding="utf-8",
        )
        assert isolated_pdf.read_isolated(source, 0) == {"checked": True}

    child.write_text("import time\ntime.sleep(5)\n", encoding="utf-8")
    monkeypatch.setattr(isolated_pdf, "TIMEOUT_SECONDS", 0.25)
    with pytest.raises(isolated_pdf.IsolatedPdfError, match="concluir"):
        isolated_pdf.read_isolated(source, 0)


@pytest.mark.parametrize("body", [b"", b"null", b"[]", b'{"a": NaN}', b"\xff"])
def test_rejects_malformed_ipc_results(body):
    with pytest.raises(isolated_pdf.IsolatedPdfError, match="inválida"):
        isolated_pdf.decode_result(body)
