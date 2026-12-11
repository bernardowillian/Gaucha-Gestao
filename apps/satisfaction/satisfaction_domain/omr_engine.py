"""Motor híbrido com seleção explícita da versão."""

import os

import cv2 as cv
import numpy as np

from . import omr
from .catalog import OPTIONS
from .omr_geometry import locate_by_endpoints
from .omr_strokes import independent_direction_masks

PREVIOUS_HYBRID = "omr-2.5.0-hibrido-rc.1"
HYBRID_VERSION = "omr-2.5.0-hibrido-rc.2"


def algorithm_version():
    selected = os.environ.get("GAUCHA_OMR_ENGINE")
    if selected == HYBRID_VERSION:
        return HYBRID_VERSION
    if selected == PREVIOUS_HYBRID and os.environ.get("GAUCHA_HOMOLOGATION") == "1":
        return PREVIOUS_HYBRID
    return omr.ALGORITHM


def hybrid_enabled():
    return algorithm_version() in (PREVIOUS_HYBRID, HYBRID_VERSION)


def review_chromatic_residue(grid, row, answer, dark):
    """Retém o voto diante de resíduos claros parecidos e uma marca distinta."""
    if answer["state"] != "valid" or len(answer["confirmed"]) < 3:
        return
    features = dict(zip(OPTIONS, answer["features"], strict=True))
    if max(features[key]["density"] for key in answer["confirmed"][1:]) < 0.035:
        return

    top, bottom = grid.ys[row : row + 2]
    pigments = {}
    for col, option in enumerate(OPTIONS):
        cell = features[option]
        if option not in answer["confirmed"] or cell["density"] > 0.015 or cell["blue_density"]:
            continue
        left, right = grid.xs[col : col + 2]
        region = np.s_[top:bottom, left:right]
        pixels = grid.image[region][dark[region]]
        if not pixels.size:
            continue
        lab = cv.cvtColor(pixels[None], cv.COLOR_BGR2LAB)[0].astype(float)
        median = np.median(lab, axis=0)
        if median[0] >= 180 and np.linalg.norm(median[1:] - 128) >= 10:
            pigments[option] = median

    leading = answer["suggested"]
    if leading not in pigments:
        return
    matching = [
        option
        for option, color in pigments.items()
        if np.linalg.norm(color - pigments[leading]) <= 12
    ]
    if len(matching) < 2:
        return
    for option in matching:
        features[option]["suspected_residue_lab"] = pigments[option].tolist()
    confirmed = [option for option in answer["confirmed"] if option not in matching]
    answer.update(
        state="pending",
        reason="Traços claros de cromia semelhante em várias opções podem mudar o voto.",
        reason_code="chromatic_residue",
        suggested=confirmed[0] if confirmed else None,
        confirmed=confirmed,
        rule=None,
    )


def hybrid_rows(grid):
    masks = independent_direction_masks(grid)
    answers = []
    for index, features in enumerate(omr.cell_features(grid, grid.profile, masks=masks)):
        answer = omr.classify_row(features, grid.profile)
        review_chromatic_residue(grid, index, answer, masks[1])
        answers.append(answer)
    return answers


def read_hybrid(grid):
    answers = hybrid_rows(grid)
    for row, answer in enumerate(answers):
        y1, y2 = grid.ys[row : row + 2]
        answer["crop"] = omr.encode_crop(grid.image[y1 : y2 + 1, grid.label_x : grid.xs[-1] + 1])
    status, crop = omr.comments(grid)
    return answers, status, crop


def recognize_grid(image):
    return locate_hybrid(image) if hybrid_enabled() else omr.locate_grid(image)


def content_window(image):
    """Localiza margens claras para uma nova tentativa geométrica."""
    h, w = image.shape[:2]
    foreground = cv.cvtColor(image, cv.COLOR_BGR2GRAY) < 230
    rows = np.flatnonzero(np.count_nonzero(foreground, axis=1) >= max(2, w // 1000))
    cols = np.flatnonzero(np.count_nonzero(foreground, axis=0) >= max(2, h // 1000))
    if not rows.size or not cols.size:
        return None
    margin = round(min(h, w) * 0.06)
    left, right = max(0, cols[0] - margin), min(w, cols[-1] + 1 + margin)
    top, bottom = max(0, rows[0] - margin), min(h, rows[-1] + 1 + margin)
    if max(right - left, bottom - top) <= 0.87 * max(h, w):
        return int(left), int(top), int(right), int(bottom)
    return None


def locate_hybrid(image, trace=None):
    robust = algorithm_version() == HYBRID_VERSION
    try:
        return locate_by_endpoints(image, trace=trace, diagnose_cut=True, recover_core=robust)
    except omr.GeometryError as initial:
        if not robust or initial.code != "columns":
            raise
        window = content_window(image)
        if window is None:
            raise
        left, top, right, bottom = window
        try:
            grid = locate_by_endpoints(
                image[top:bottom, left:right], trace=trace, diagnose_cut=True, recover_core=True
            )
        except omr.GeometryError as retry:
            if retry.code == "clipped_cells":
                raise
            raise initial from retry
        grid.geometry.update(content_window=window, full_raster_size=list(image.shape[:2][::-1]))
        return grid
