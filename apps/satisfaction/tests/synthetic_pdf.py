"""Formulários inteiramente sintéticos gerados em memória para Pytest e Playwright."""

import sys
import zlib
from pathlib import Path

import cv2 as cv
import numpy as np

XS = (65, 425, 505, 585, 665, 745, 825)
YS = (252, 292, 312, 332, 352, 372, 392, 412, 432)
BLUE = (181, 48, 22)
BLACK = (26, 25, 25)


def form(marks=(), *, rotation=0, skew=0, comment=False, shift=(0, 0), mono=False):
    xs = (285, *XS[1:]) if mono else XS
    ys = (272, *YS[1:]) if mono else YS
    comment_bottom = 498 if mono else 480
    image = np.full((600, 920, 3), 255, np.uint8)
    for y in (*ys, 210, comment_bottom):
        cv.line(image, (xs[0], y), (xs[-1], y), BLACK, 2)
    for x in xs:
        cv.line(
            image, (x, 210), (x, ys[-1] if x not in (xs[0], xs[-1]) else comment_bottom), BLACK, 2
        )
    cv.putText(image, "PESQUISA SINTETICA", (65, 112), cv.FONT_HERSHEY_SIMPLEX, 1.3, BLACK, 2)
    for index, y in enumerate(ys[1:], 1):
        cv.putText(
            image,
            f"Indicador sintetico {index}",
            (xs[0] + 13, y - 5),
            cv.FONT_HERSHEY_SIMPLEX,
            0.40,
            BLACK,
            1,
        )
    cv.putText(image, "Comentario", (xs[0] + 13, 448), cv.FONT_HERSHEY_SIMPLEX, 0.38, BLACK, 1)
    for row, col, color, kind in marks:
        center = ((xs[col + 1] + xs[col + 2]) // 2, (ys[row] + ys[row + 1]) // 2)
        x, y = center
        if kind == "tiny":
            cv.line(image, (x - 3, y - 3), (x + 2, y + 2), color, 1, cv.LINE_AA)
            continue
        if kind == "check":
            cv.polylines(
                image,
                [np.array([(x - 9, y), (x - 3, y + 5), (x + 8, y - 6)])],
                False,
                color,
                2,
                cv.LINE_AA,
            )
            continue
        if kind == "blob":
            cv.rectangle(image, (x - 6, y - 3), (x + 6, y + 3), color, cv.FILLED)
            continue
        if kind == "boundary":
            y = ys[row + 1] - 5
        whole = kind in ("x", "boundary", "long")
        vertical = 8 if whole else 5
        if kind == "long":
            vertical = 12
        cv.line(image, (x - 10, y - vertical), (x + 10, y + vertical), color, 2, cv.LINE_AA)
        if whole:
            cv.line(image, (x + 10, y - vertical), (x - 10, y + vertical), color, 2, cv.LINE_AA)
        elif kind == "erased":
            cv.line(image, (x - 5, y - 3), (x + 5, y + 4), color, 2, cv.LINE_AA)
    if comment:
        cv.polylines(
            image,
            [np.array([(165, 461), (174, 451), (179, 469), (207, 456), (213, 465), (250, 450)])],
            False,
            BLUE,
            2,
            cv.LINE_AA,
        )
    if skew or shift != (0, 0):
        matrix = cv.getRotationMatrix2D((460, 300), skew, 1)
        matrix[:, 2] += shift
        image = cv.warpAffine(image, matrix, (920, 600), borderValue=(255, 255, 255))
    return np.ascontiguousarray(np.rot90(image, rotation))


def synthetic_pages():
    return [
        form(
            [
                (0, 0, BLUE, "long"),
                (1, 1, BLACK, "x"),
                (2, 2, BLUE, "x"),
                (2, 3, BLACK, "x"),
                (3, 3, BLACK, "x"),
                (4, 4, BLUE, "x"),
                (5, 2, BLACK, "x"),
            ],
            comment=True,
        ),
        form(rotation=3, skew=2.6, shift=(8, -19)),
        np.full((600, 920, 3), 255, np.uint8),
    ]


def pdf_bytes(images, sizes=None):
    objects = [b"<< /Type /Catalog /Pages 2 0 R >>", b""]
    children = []
    for index, image in enumerate(images):
        resource = len(objects) + 1
        page, contents = resource + 1, resource + 2
        height, width = image.shape[:2]
        w, h = sizes[index] if sizes else (width / 2, height / 2)
        compressed = zlib.compress(cv.cvtColor(image, cv.COLOR_BGR2RGB).tobytes())
        objects.append(
            f"<< /Type /XObject /Subtype /Image /Width {width} /Height {height} "
            f"/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode "
            f"/Length {len(compressed)} >>\nstream\n".encode()
            + compressed
            + b"\nendstream"
        )
        objects.append(
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {w} {h}] "
            f"/Resources << /XObject << /Im {resource} 0 R >> >> /Contents {contents} 0 R >>".encode()
        )
        instructions = f"q {w} 0 0 {h} 0 0 cm /Im Do Q".encode()
        objects.append(
            f"<< /Length {len(instructions)} >>\nstream\n".encode() + instructions + b"\nendstream"
        )
        children.append(f"{page} 0 R")
    objects[1] = f"<< /Type /Pages /Count {len(children)} /Kids [{' '.join(children)}] >>".encode()
    data = b"%PDF-1.7\n"
    offsets = [0]
    for index, obj in enumerate(objects, 1):
        offsets.append(len(data))
        data += f"{index} 0 obj\n".encode() + obj + b"\nendobj\n"
    xref = len(data)
    data += f"xref\n0 {len(offsets)}\n0000000000 65535 f \n".encode()
    data += b"".join(f"{offset:010} 00000 n \n".encode() for offset in offsets[1:])
    return (
        data
        + f"trailer\n<< /Root 1 0 R /Size {len(offsets)} >>\nstartxref\n{xref}\n%%EOF\n".encode()
    )


if __name__ == "__main__":
    pages = [form(mono=True)] if "--complement" in sys.argv[2:] else synthetic_pages()
    if "--report-warnings" in sys.argv[2:]:
        pages[1] = form(rotation=3, comment=True)
        unreadable = form([(0, 0, BLUE, "blob")], mono=True)[:, 289:]
        unreadable[495:501] = 255
        pages.append(unreadable)
    Path(sys.argv[1]).write_bytes(pdf_bytes(pages))
