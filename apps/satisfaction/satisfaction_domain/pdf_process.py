"""Ponto de entrada do subprocesso que abre PDFs e processa uma página por vez."""

import base64
import hashlib
import json
import math
import re
import sys
from contextlib import closing
from dataclasses import asdict
from pathlib import Path

from .pdf_limits import limit_memory

MAX_RASTER_PIXELS = 4_000_000
MAX_RASTER_SIDE = 2700


def open_document(path):
    import pypdfium2 as pdf
    import pypdfium2_raw as raw

    with path.open("rb") as source:
        if not re.match(rb"%PDF-(?:1\.[0-7]|2\.0)[\r\n]", source.read(12)):
            return {"error": "O conteúdo não corresponde a um PDF."}
    try:
        document = pdf.PdfDocument(path)
    except pdf.PdfiumError as error:
        if error.err_code in (raw.FPDF_ERR_PASSWORD, raw.FPDF_ERR_SECURITY):
            return {"error": "O PDF está protegido. Selecione uma cópia desprotegida."}
        return {"error": "O PDF está corrompido ou não pôde ser aberto."}
    if raw.FPDF_GetSecurityHandlerRevision(document.raw) != -1:
        document.close()
        return {"error": "O PDF está protegido. Selecione uma cópia desprotegida."}
    return document


def run(path: Path, page_number: int, original=False, rotation=0, model="modelo_01"):
    import pypdfium2 as pdf

    document = open_document(path)
    if isinstance(document, dict):
        return document
    with document:
        if not page_number:
            return {"pages": len(document)}
        with closing(document[page_number - 1]) as page:
            try:
                bitmap = render_page(page, rotation=rotation)
            except (ValueError, pdf.PdfiumError) as error:
                return {
                    "error": str(error)
                    if isinstance(error, ValueError)
                    else "Não foi possível renderizar a página do PDF.",
                    "reason_code": "render",
                }
            with closing(bitmap):
                if original:
                    from .omr import encode_crop

                    return {"image": as_base64(encode_crop(bitmap.to_numpy()))}
                return read_bitmap(bitmap, model)


def page_dimensions(page):
    width, height = page.get_size()
    if not all(math.isfinite(side) and 40 <= side <= 2000 for side in (width, height)):
        raise ValueError("Dimensões da página fora do limite do piloto.")
    return width, height


def render_page(page, dpi=300, rotation=0):
    width, height = page_dimensions(page)
    scale = min(
        dpi / 72,
        (MAX_RASTER_SIDE - 1) / max(width, height),
        math.sqrt(MAX_RASTER_PIXELS / ((width + 1) * (height + 1))),
    )
    return page.render(scale=scale, rotation=rotation)


def as_base64(content):
    return base64.b64encode(content).decode("ascii") if content else None


def read_bitmap(bitmap, model="modelo_01"):
    import cv2 as cv

    from . import omr_model02
    from .catalog import MODELS
    from .omr import GeometryError, read_grid
    from .omr_engine import algorithm_version, hybrid_enabled, read_hybrid, recognize_grid

    cv.setNumThreads(1)
    image = bitmap.to_numpy()
    digest = hashlib.sha256(f"{image.shape}:".encode())
    digest.update(image.tobytes())
    if model not in MODELS:
        raise ValueError("Modelo de formulário desconhecido.")
    second = model == "modelo_02"
    result = {
        "raster_sha256": digest.hexdigest(),
        "algorithm_version": omr_model02.ALGORITHM if second else algorithm_version(),
    }
    try:
        # O modelo vem da pesquisa. Nenhuma das leituras escolhe o outro formulário.
        if second:
            grid = omr_model02.locate(image)
            rows, comment, comment_crop = omr_model02.read(grid, hybrid_enabled())
        else:
            grid = recognize_grid(image)
            omr_model02.guard_model01(image, grid)
            rows, comment, comment_crop = (read_hybrid if hybrid_enabled() else read_grid)(grid)
    except GeometryError as error:
        return {
            **result,
            "geometry": str(error),
            "reason_code": error.code,
            "geometry_details": error.evidence,
            "comment_status": "unreadable",
        }
    for row in rows:
        if "crop" in row:
            row["crop"] = as_base64(row["crop"])
    return {
        **result,
        "profile": asdict(grid.profile),
        "geometry_details": grid.geometry,
        "rows": rows,
        "comment_status": comment,
        "comment_crop": as_base64(comment_crop),
    }


def export_originals(path, directory, pages):
    import pypdfium2 as pdf

    from .omr import encode_crop

    document = open_document(path)
    if isinstance(document, dict):
        return
    with document:
        for number, rotation in pages:
            if not 1 <= number <= len(document):
                continue
            try:
                with closing(document[number - 1]) as page:
                    with closing(render_page(page, rotation=rotation)) as bitmap:
                        content = encode_crop(bitmap.to_numpy())
                if content:
                    partial = directory / f"{number}.tmp"
                    partial.write_bytes(content)
                    partial.replace(directory / f"{number}.jpg")
            except ValueError, pdf.PdfiumError:
                continue


def main():
    limit_memory()
    try:
        if sys.argv[1:2] == ["export-originals"]:
            export_originals(Path(sys.argv[2]), Path(sys.argv[3]), json.load(sys.stdin))
            return
        original = sys.argv[3:4] == ["original"]
        rotation = int(sys.argv[4]) if original and len(sys.argv) > 4 else 0
        result = run(Path(sys.argv[1]), int(sys.argv[2]), original, rotation)
    except Exception:
        # Dados de formulários e caminhos locais não entram na saída de diagnóstico.
        result = {"error": "A leitura da página foi interrompida.", "reason_code": "processing"}
    print(json.dumps(result, ensure_ascii=True))


if __name__ == "__main__":
    main()
