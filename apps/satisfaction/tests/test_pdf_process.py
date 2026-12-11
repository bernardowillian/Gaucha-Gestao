import json
import os
import subprocess
import sys
from contextlib import closing

import pytest
from pypdfium2 import PdfDocument

from satisfaction_domain.catalog import INDICATORS
from satisfaction_domain.omr_engine import HYBRID_VERSION
from satisfaction_domain.pdf_process import MAX_RASTER_PIXELS, MAX_RASTER_SIDE, render_page, run

from synthetic_pdf import BLUE, form, pdf_bytes


@pytest.mark.parametrize("mono", [False, True])
def test_read_synthetic_pdf_in_bounded_process(tmp_path, mono):
    source = tmp_path / "sintetico.pdf"
    source.write_bytes(pdf_bytes([form([(0, 0, BLUE, "x")], mono=mono)]))
    assert run(source, 0) == {"pages": 1}

    result = subprocess.run(
        [sys.executable, "-B", "-m", "satisfaction_domain.pdf_process", str(source), "1"],
        env={**os.environ, "GAUCHA_OMR_ENGINE": HYBRID_VERSION, "OPENBLAS_NUM_THREADS": "1"},
        capture_output=True,
        text=True,
        check=True,
        timeout=30,
    )
    page = json.loads(result.stdout)
    assert page["algorithm_version"] == "omr-2.5.0-hibrido-rc.2"
    assert len(page["raster_sha256"]) == 64
    assert len(page["rows"]) == len(INDICATORS) == 8
    assert page["rows"][0]["state"] == "valid"
    assert page["rows"][0]["suggested"] == "muito_satisfeito"
    assert all(row["state"] == "blank" for row in page["rows"][1:])


def test_raster_respects_side_and_pixel_limits():
    with PdfDocument(pdf_bytes([form()], sizes=[(2000, 1100)])) as document:
        with closing(document[0]) as page, closing(render_page(page)) as raster:
            assert max(raster.width, raster.height) <= MAX_RASTER_SIDE
            assert raster.width * raster.height <= MAX_RASTER_PIXELS


def test_rejects_small_page_and_non_pdf(tmp_path):
    path = tmp_path / "entrada.pdf"
    path.write_bytes(pdf_bytes([form()], sizes=[(35, 100)]))
    assert run(path, 1)["reason_code"] == "render"
    path.write_text("Conteúdo sintético sem cabeçalho PDF.")
    assert run(path, 0) == {"error": "O conteúdo não corresponde a um PDF."}
