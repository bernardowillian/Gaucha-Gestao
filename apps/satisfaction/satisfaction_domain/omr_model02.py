"""Localização do Modelo 02 pela assinatura da tabela e guardas entre modelos.

Medidas em milímetros da referência sintética aprovada (folha 210 x 105 mm).
"""

from itertools import pairwise
from statistics import median

import cv2 as cv
import numpy as np

from . import omr, omr_engine

# Larguras de Ótimo a Péssimo, desiguais no impresso.
OPTION_WIDTHS = (16.55, 16.13, 13.80, 14.44, 15.28)
TABLE_WIDTH = sum(OPTION_WIDTHS)
COLUMNS = tuple(sum(OPTION_WIDTHS[:n]) / TABLE_WIDTH for n in range(6))
# Traços do cabeçalho das opções e das dez linhas, nas posições impressas.
LINE_POSITIONS = (
    22.23,
    26.92,
    31.58,
    36.03,
    40.72,
    45.38,
    49.83,
    54.53,
    59.18,
    63.63,
    68.33,
    72.77,
)
LINES = len(LINE_POSITIONS)
LINE_RATIOS = tuple(
    (y - LINE_POSITIONS[0]) / (LINE_POSITIONS[-1] - LINE_POSITIONS[0]) for y in LINE_POSITIONS
)
PITCH = (LINE_POSITIONS[-1] - LINE_POSITIONS[0]) / (LINES - 1) / TABLE_WIDTH
INDICATOR_ROWS = 10
# Campo de comentário e folha abaixo dele, sem avançar até a borda física.
COMMENT_BOX = 16.76
COMMENT_MARGIN = 14.0
LABEL_EDGE = 100.16
ALGORITHM = "omr-m02-1.0"
INCOMPATIBLE = "A grade não corresponde ao modelo de formulário da pesquisa."

PROFILE = omr.Profile(
    version="gaucha-modelo02-v1",
    first_row_ratio=1,
    weak=omr.MONO.weak,
    strong=omr.MONO.strong,
)


def _prepare(image):
    scale = min(1, PROFILE.long_edge / max(image.shape[:2]))
    reduced = cv.resize(image, None, fx=scale, fy=scale, interpolation=cv.INTER_AREA)
    angle = _refine_angle(reduced, omr.skew_angle(reduced, PROFILE.max_skew))
    aligned, matrix = omr.deskew_with_padding(reduced, angle)
    mask = omr.adaptive_ink(cv.cvtColor(aligned, cv.COLOR_BGR2GRAY))
    return reduced, angle, aligned, matrix, mask


def _refine_angle(image, angle):
    """Procura o ângulo com as linhas mais nítidas em torno da estimativa de Hough."""
    ink = omr.adaptive_ink(cv.cvtColor(image, cv.COLOR_BGR2GRAY))
    ys, xs = np.nonzero(ink)
    if not len(xs):
        return angle
    xs, ys = xs - ink.shape[1] / 2, ys - ink.shape[0] / 2

    def sharpness(candidate):
        radians = np.deg2rad(candidate)
        sine, cosine = np.sin(radians), np.cos(radians)
        total = 0.0
        # Projeções dos pontos com tinta, sem rotacionar o raster a cada tentativa.
        for values in (ys * cosine - xs * sine, xs * cosine + ys * sine):
            counts = np.bincount(np.rint(values - values.min()).astype(np.int64))
            total += float(np.square(counts, dtype=np.float64).sum())
        return total

    coarse = max(np.arange(angle - 1.2, angle + 1.21, 0.2), key=sharpness)
    return float(max(np.arange(coarse - 0.15, coarse + 0.16, 0.05), key=sharpness))


def _column_sets(xs, width, tolerance):
    for left in xs:
        for right in xs:
            span = right - left
            if not 0.15 * width <= span <= 0.60 * width:
                continue
            columns = tuple(min(xs, key=lambda x: abs(x - (left + c * span))) for c in COLUMNS)
            error = max(abs(x - (left + c * span)) for x, c in zip(columns, COLUMNS)) / span
            if len(set(columns)) == 6 and error <= tolerance:
                yield columns, error


def _continuity(vertical, x, top, bottom):
    top, bottom = max(0, top), min(vertical.shape[0], bottom)
    if bottom <= top:
        return 0.0
    return float(np.any(vertical[top:bottom, max(0, x - 4) : x + 5], axis=1).mean())


def _candidates(mask, turn, tolerance):
    ink = np.ascontiguousarray(np.rot90(mask, turn))
    horizontal, vertical = omr.line_masks(ink)
    height, width = ink.shape
    xs = omr.peaks(np.count_nonzero(vertical, axis=0), height * 0.11)
    for columns, error in _column_sets(xs, width, tolerance):
        span = columns[-1] - columns[0]
        nominal = PITCH * span
        band = cv.dilate(horizontal[:, columns[0] : columns[-1]], np.ones((3, 1), np.uint8))
        ys = omr.peaks(np.count_nonzero(band, axis=1) / span, 0.45)
        for first in ys:
            for last in ys:
                # O passo é medido na folha: escalas diferentes por eixo são comuns.
                pitch = (last - first) / (LINES - 1)
                if not 0.94 * nominal <= pitch <= 1.06 * nominal:
                    continue
                expected = [first + ratio * (last - first) for ratio in LINE_RATIOS]
                rows = tuple(min(ys, key=lambda y: abs(y - target)) for target in expected)
                deviation = [abs(y - target) / pitch for y, target in zip(rows, expected)]
                if len(set(rows)) != LINES or max(deviation) > 0.12:
                    continue
                support = min(_continuity(vertical, x, rows[0], rows[-1]) for x in columns)
                if support < 0.6:
                    continue
                # Extremidades: as divisórias internas não seguem além da grade.
                gap = round(0.2 * pitch)
                outside = (
                    (rows[0] - round(pitch) + gap, rows[0] - gap),
                    (rows[-1] + gap, rows[-1] + round(pitch) - gap),
                )
                if any(
                    sum(_continuity(vertical, columns[i], a, b) >= 0.6 for i in (1, 3, 4)) > 1
                    for a, b in outside
                ):
                    continue
                score = support - float(np.mean(deviation)) - error
                yield score, turn, columns, rows


def _search(image, tolerance):
    reduced, angle, aligned, matrix, mask = _prepare(image)
    found = [c for turn in range(4) for c in _candidates(mask, turn, tolerance)]
    found.sort(key=lambda item: item[0], reverse=True)
    return (reduced, angle, aligned, matrix), found


def has_signature(image):
    """Indica a presença da tabela do Modelo 02. Serve somente para recusar."""
    return bool(_search(image, 0.018)[1])


def locate(image):
    (reduced, angle, aligned, matrix), found = _search(image, 0.018)
    if not found:
        raise omr.GeometryError(
            "Não foi possível confirmar a grade do modelo da pesquisa.", "model02_grid"
        )
    score, turn, columns, rows = found[0]
    for other, other_turn, other_columns, other_rows in found[1:]:
        if score - other >= 0.1:
            break
        if other_turn != turn or any(
            abs(a - b) > 8 for a, b in zip((*columns, *rows), (*other_columns, *other_rows))
        ):
            raise omr.GeometryError(
                "A posição ou a orientação da grade ficou ambígua.", "ambiguous_grid"
            )
    votes = rows[1:]
    if not omr.cells_inside_source(
        columns, votes, turn, aligned.shape[:2], matrix, reduced.shape[:2]
    ):
        raise omr.GeometryError("A digitalização cortou parte das células.", "clipped_cells")

    full_aligned, _ = omr.deskew_with_padding(image, angle)
    full = np.ascontiguousarray(np.rot90(full_aligned, turn))
    small = np.rot90(aligned, turn)
    fx, fy = image.shape[1] / reduced.shape[1], image.shape[0] / reduced.shape[0]
    if turn % 2:
        fx, fy = fy, fx

    def scaled(values, small_size, full_size, factor):
        return tuple(
            round((v - (small_size - 1) / 2) * factor + (full_size - 1) / 2) for v in values
        )

    xs = scaled(columns, small.shape[1], full.shape[1], fx)
    ys = scaled(votes, small.shape[0], full.shape[0], fy)
    per_mm = (xs[-1] - xs[0]) / TABLE_WIDTH
    return omr.Grid(
        full,
        omr.adaptive_ink(cv.cvtColor(full, cv.COLOR_BGR2GRAY)),
        xs,
        ys,
        max(0, round(xs[0] - LABEL_EDGE * per_mm)),
        min(full.shape[0], round(ys[-1] + COMMENT_BOX * per_mm)),
        PROFILE,
        omr.geometry_details(
            "modelo02-assinatura", angle, turn, columns, votes, round(float(score), 3)
        ),
    )


def comments(grid):
    """Recorta o campo e a margem segura abaixo dele, onde o texto costuma continuar."""
    per_mm = (grid.xs[-1] - grid.xs[0]) / TABLE_WIDTH
    height, width = grid.image.shape[:2]
    top = grid.ys[-1] + round(0.6 * per_mm)
    bottom = min(height, round(grid.ys[-1] + (COMMENT_BOX + COMMENT_MARGIN) * per_mm))
    left = grid.label_x
    right = min(width, round(grid.xs[-1] + 2 * per_mm))
    if bottom - top < COMMENT_BOX * per_mm * 0.8 or right <= left:
        return "unreadable", None
    crop = grid.image[top:bottom, left:right]
    ink = omr.adaptive_ink(cv.cvtColor(crop, cv.COLOR_BGR2GRAY))
    long_rule = np.ones((1, max(15, round(25 * per_mm))), np.uint8)
    rules = cv.morphologyEx(ink, cv.MORPH_OPEN, long_rule)
    upright = cv.morphologyEx(
        ink, cv.MORPH_OPEN, np.ones((max(15, round(10 * per_mm)), 1), np.uint8)
    )
    ink[cv.dilate(rules | upright, np.ones((5, 5), np.uint8)) != 0] = 0
    # Rótulo impresso no canto superior esquerdo.
    ink[: round(6 * per_mm), : round(72 * per_mm)] = 0
    _, _, parts, _ = cv.connectedComponentsWithStats(ink)
    minimum = max(12, round(0.5 * per_mm * per_mm))
    present = int(parts[1:, cv.CC_STAT_AREA][parts[1:, cv.CC_STAT_AREA] >= minimum].sum())
    return ("possible" if present >= 8 * per_mm * per_mm else "none"), omr.encode_crop(crop)


# A célula tem cerca de metade da área da célula do Modelo 01 e os limiares são
# proporcionais à área: um ponto solto alcançaria a confirmação. Traço curto e
# escasso vai para revisão; nunca é publicado como voto.
SMALL_SPREAD = 0.35
SMALL_DENSITY = 0.035


def review_small_mark(answer):
    if answer["state"] != "valid":
        return
    cell = answer["features"][list(omr.OPTIONS).index(answer["suggested"])]
    if cell["spread"] < SMALL_SPREAD and cell["density"] < SMALL_DENSITY:
        answer.update(
            state="pending",
            reason="A marca mais favorável é pequena demais para confirmar um voto.",
            reason_code="compact_particle",
            rule=None,
        )


# Um traço que atravessa a divisória confirma duas células vizinhas. A regra da
# opção mais favorável não pode escolher a ponta do traço: sem ao menos metade da
# tinta da vizinha, a linha vai para revisão.
CROSSING_RATIO = 0.5


def review_crossing_mark(answer):
    if answer["state"] != "valid":
        return
    options = list(omr.OPTIONS)
    chosen = options.index(answer["suggested"])
    density = answer["features"][chosen]["density"]
    for near in (chosen - 1, chosen + 1):
        if (
            0 <= near < len(options)
            and options[near] in answer["confirmed"]
            and density < CROSSING_RATIO * answer["features"][near]["density"]
        ):
            answer.update(
                state="pending",
                reason="O traço da opção mais favorável parece vir da célula vizinha.",
                reason_code="neighbor_ink",
                rule=None,
            )
            return


def read(grid, hybrid):
    """Classifica as dez linhas com o mesmo classificador e anexa os recortes."""
    if hybrid:
        rows = omr_engine.hybrid_rows(grid)
    else:
        rows = [omr.classify_row(c, grid.profile) for c in omr.cell_features(grid, grid.profile)]
    for row, answer in enumerate(rows):
        review_small_mark(answer)
        review_crossing_mark(answer)
        y1, y2 = grid.ys[row : row + 2]
        answer["crop"] = omr.encode_crop(grid.image[y1 : y2 + 1, grid.label_x : grid.xs[-1] + 1])
    status, crop = comments(grid)
    return rows, status, crop


def exceeds_model01(grid):
    """Linhas no mesmo passo, com as divisórias, além das oito aceitas pelo Modelo 01."""
    height, width = grid.image.shape[:2]
    scale = min(1, grid.profile.long_edge / max(height, width))
    reduced = cv.resize(grid.image, None, fx=scale, fy=scale, interpolation=cv.INTER_AREA)
    ink = omr.adaptive_ink(cv.cvtColor(reduced, cv.COLOR_BGR2GRAY))
    xs = [round(x * scale) for x in grid.xs]
    ys = [round(y * scale) for y in grid.ys]
    row = float(median(b - a for a, b in pairwise(ys)))
    horizontal, vertical = omr.line_masks(ink)
    band = cv.dilate(horizontal[:, xs[0] : xs[-1]], np.ones((3, 1), np.uint8))
    lines = omr.peaks(np.count_nonzero(band, axis=1) / (xs[-1] - xs[0]), 0.45)

    def walk(y, step):
        count = 0
        while count < 4:
            near = [line for line in lines if abs(line - (y + step)) <= 0.2 * row]
            if not near:
                break
            top, bottom = sorted((round(y), near[0]))
            if sum(_continuity(vertical, x, top, bottom) >= 0.7 for x in xs[1:-1]) < 3:
                break
            y = near[0]
            count += 1
        return count

    return walk(ys[0], -row) >= 2 or walk(ys[-1], row) >= 1


def guard_model01(image, grid):
    """Recusa a grade do Modelo 01 quando a folha indica o outro formulário."""
    if exceeds_model01(grid) or has_signature(image):
        raise omr.GeometryError(INCOMPATIBLE, "incompatible_model")
