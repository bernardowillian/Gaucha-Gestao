import os, sys, tempfile
os.environ["GAUCHA_OMR_ENGINE"]="omr-2.5.0-hibrido-rc.2"
sys.path.insert(0,"/repo/tests")
from pathlib import Path
import cv2 as cv, numpy as np
from satisfaction_domain import pdf_process
from synthetic_pdf import pdf_bytes
A4=[(595.276,841.89)]
def read(page):
    """Caminho do produto: PDF -> render_page -> motor híbrido."""
    cv.setNumThreads(1)
    with tempfile.NamedTemporaryFile(suffix=".pdf") as f:
        f.write(pdf_bytes([page],A4)); f.flush()
        return pdf_process.run(Path(f.name),1)
