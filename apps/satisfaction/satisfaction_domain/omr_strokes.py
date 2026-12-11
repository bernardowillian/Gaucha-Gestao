"""Testa a atribuição de fragmentos azuis separados pela linha impressa."""

import cv2 as cv
import numpy as np

from . import omr


def bridge_masks(grid, gap=5):
    blue, dark = omr.writing_masks(grid)
    joined = blue.copy()
    for y in grid.ys[1:-1]:
        patch = blue[y - gap : y + gap + 1]
        closed = cv.morphologyEx(
            patch.astype(np.uint8), cv.MORPH_CLOSE, np.ones((gap, 1), np.uint8)
        )
        joined[y - 1 : y + 2] |= closed[gap - 1 : gap + 2] != 0
    kept, dark = omr.attribute_blue_strokes(grid, joined, dark)
    return kept & blue, dark


def read_bridged(grid, gap=5):
    features = omr.cell_features(grid, grid.profile, masks=bridge_masks(grid, gap))
    return [omr.classify_row(row, grid.profile) for row in features]


def directional_kernels(gap):
    for slope in (-2, -1, -0.5, 0.5, 1, 2):
        kernel = np.zeros((gap, 2 * gap + 1), np.uint8)
        offset = round(slope * (gap // 2))
        cv.line(kernel, (gap - offset, 0), (gap + offset, gap - 1), 1, 1)
        yield kernel


def directional_masks(grid, gap=9):
    """Testa continuação de segmentos oblíquos nas faixas junto às divisórias."""
    blue, dark = omr.writing_masks(grid)
    joined = blue.copy()
    radius = gap // 2
    kernels = tuple(directional_kernels(gap))
    for y in grid.ys[1:-1]:
        patch = blue[y - gap : y + gap + 1].astype(np.uint8)
        target = joined[y - radius : y + radius + 1]
        for kernel in kernels:
            closed = cv.morphologyEx(patch, cv.MORPH_CLOSE, kernel)
            target |= closed[gap - radius : gap + radius + 1] != 0
    kept, dark = omr.attribute_blue_strokes(grid, joined, dark)
    return kept & blue, dark


def read_directional(grid, gap):
    features = omr.cell_features(grid, grid.profile, masks=directional_masks(grid, gap))
    return [omr.classify_row(row, grid.profile) for row in features]


def independent_direction_masks(grid, gap=9):
    """Testa a propriedade do traço em uma direção por vez."""
    blue, dark = omr.writing_masks(grid)
    residual_blue, residual_dark = blue.copy(), dark.copy()
    radius = gap // 2
    for kernel in directional_kernels(gap):
        joined = blue.copy()
        for y in grid.ys[1:-1]:
            patch = blue[y - gap : y + gap + 1].astype(np.uint8)
            closed = cv.morphologyEx(patch, cv.MORPH_CLOSE, kernel)
            joined[y - radius : y + radius + 1] |= closed[gap - radius : gap + radius + 1] != 0
        kept, dark_kept = omr.attribute_blue_strokes(grid, joined, dark)
        residual_blue &= kept
        residual_dark &= dark_kept
    return residual_blue, residual_dark


def read_independent_directions(grid):
    features = omr.cell_features(grid, grid.profile, masks=independent_direction_masks(grid))
    return [omr.classify_row(row, grid.profile) for row in features]
