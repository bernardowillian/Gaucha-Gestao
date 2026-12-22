"""Decodificação dos recortes no mesmo confinamento Linux usado para o PDF."""

import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory


def check_jpegs(images):
    if not images:
        return
    with TemporaryDirectory() as directory:
        path = Path(directory) / "crops"
        with path.open("wb") as output:
            for data in images:
                if (
                    not data.startswith(b"\xff\xd8\xff")
                    or not data.endswith(b"\xff\xd9")
                    or len(data) > 3145728
                ):
                    raise ValueError("JPEG histórico inválido.")
                output.write(len(data).to_bytes(4))
                output.write(data)
        result = subprocess.run(
            [sys.executable, "-I", "-S", "-B", str(Path(__file__).resolve()), str(path)],
            env={"OPENBLAS_NUM_THREADS": "1", "OPENCV_IO_MAX_IMAGE_PIXELS": "4000000"},
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=20,
            check=False,
        )
        if result.returncode:
            raise ValueError("Recorte histórico inválido.")


if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from isolated_pdf import confine

    source = Path(sys.argv[1])
    confine(source)
    import cv2
    import numpy

    with source.open("rb") as stream:
        while size := stream.read(4):
            data = stream.read(int.from_bytes(size))
            pixels = cv2.imdecode(numpy.frombuffer(data, dtype=numpy.uint8), cv2.IMREAD_COLOR)
            if pixels is None or pixels.shape[0] * pixels.shape[1] > 4000000:
                sys.exit(1)
