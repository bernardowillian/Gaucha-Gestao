"""Leitura geométrica local do modelo de pesquisa, sem OCR."""

from dataclasses import dataclass, field
from statistics import median

import cv2 as cv
import numpy as np

from .catalog import OPTIONS


@dataclass(frozen=True)
class Profile:
    version: str = "gaucha-colorido-v1"
    long_edge: int = 1500
    max_skew: float = 12
    column_tolerance: float = 0.14
    row_to_column_min: float = 0.17
    row_to_column_max: float = 0.65
    first_row_ratio: float = 2
    label_width: tuple[float, float] = (3.3, 5.6)
    comment_height: tuple[float, float] = (1.8, 3.1)
    weak: float = 0.0028
    strong: float = 0.0060


PROFILE = Profile()
MONO = Profile(
    version="gaucha-monocromatico-v2",
    first_row_ratio=1,
    row_to_column_min=0.15,
    label_width=(1.35, 2.2),
    comment_height=(2.3, 4.1),
    weak=0.0032,
    strong=0.007,
)
PROFILES = (PROFILE, MONO)
ALGORITHM = "omr-2.4.0-exp.1"
BEST_MARKED_RULE = "best_marked_option_v1"


class GeometryError(Exception):
    def __init__(self, message, code, evidence=None):
        super().__init__(message)
        self.code = code
        self.evidence = evidence or {}


@dataclass
class Grid:
    image: np.ndarray
    ink: np.ndarray
    xs: tuple[int, ...]
    ys: tuple[int, ...]
    label_x: int
    comment_bottom: int | None
    profile: Profile
    geometry: dict = field(default_factory=dict)


def adaptive_ink(gray):
    return cv.adaptiveThreshold(
        gray, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY_INV, 35, 14
    )


def skew_angle(image, max_skew):
    edges = cv.Canny(cv.cvtColor(image, cv.COLOR_BGR2GRAY), 55, 160)
    minimum = round(min(image.shape[:2]) * 0.17)
    segments = cv.HoughLinesP(edges, 1, np.pi / 720, 76, minLineLength=minimum, maxLineGap=24)
    angles = []
    if segments is not None:
        for x1, y1, x2, y2 in segments[:, 0]:
            angle = (np.degrees(np.arctan2(y2 - y1, x2 - x1)) + 45) % 90 - 45
            if abs(angle) <= max_skew:
                angles.append(float(angle))
    return median(angles) if angles else 0


def rotate(image, angle):
    height, width = image.shape[:2]
    matrix = cv.getRotationMatrix2D((width / 2, height / 2), angle, 1)
    return cv.warpAffine(image, matrix, (width, height), borderValue=(255, 255, 255))


def peaks(histogram, minimum):
    positions = np.flatnonzero(histogram >= minimum)
    groups = np.split(positions, np.flatnonzero(np.diff(positions) > 3) + 1)
    return [int(group[np.argmax(histogram[group])]) for group in groups if len(group)]


def option_columns(xs, width, profile):
    for left in xs:
        for right in xs:
            step = (right - left) / 5
            if not 0.048 * width <= step <= 0.15 * width:
                continue
            expected = [left + step * index for index in range(6)]
            columns = tuple(min(xs, key=lambda x: abs(x - target)) for target in expected)
            if all(
                abs(x - target) <= profile.column_tolerance * step
                for x, target in zip(columns, expected, strict=True)
            ):
                yield columns


def column_candidates(vertical, profile):
    height, width = vertical.shape
    xs = peaks(np.count_nonzero(vertical, axis=0), height * 0.20)
    for columns in option_columns(xs, width, profile):
        left, right = columns[0], columns[-1]
        step = (right - left) / 5
        labels = [
            x
            for x in xs
            if profile.label_width[0] * step < left - x < profile.label_width[1] * step
        ]
        if labels:
            yield (
                columns,
                min(labels, key=lambda x: abs(left - x - sum(profile.label_width) / 2 * step)),
            )


def row_candidates(horizontal, vertical, xs, profile):
    left, right = xs[0], xs[-1]
    step = (right - left) / 5
    profile_y = np.count_nonzero(horizontal[:, left:right], axis=1)
    ys = peaks(profile_y, (right - left) * 0.50)
    comment_lines = peaks(profile_y, (right - left) * 0.31)
    for first in ys:
        for second in ys:
            row = (second - first) / profile.first_row_ratio
            if not step * profile.row_to_column_min <= row <= step * profile.row_to_column_max:
                continue
            expected = (first, *(second + row * i for i in range(8)))
            matched = tuple(min(ys, key=lambda y: abs(y - target)) for target in expected)
            if len(set(matched)) != 9 or any(
                abs(y - target) > row * 0.26 for y, target in zip(matched, expected, strict=True)
            ):
                continue
            coverage = [
                np.count_nonzero(
                    np.any(vertical[first : matched[-1], max(0, x - 5) : x + 6], axis=1)
                )
                / (matched[-1] - first)
                for x in xs
            ]
            if min(coverage) >= 0.65:
                score = sum(coverage) - sum(abs(a - b) / row for a, b in zip(matched, expected))
                yield (
                    matched,
                    score,
                    next(
                        (
                            y
                            for y in comment_lines
                            if profile.comment_height[0] * row
                            < y - matched[-1]
                            < profile.comment_height[1] * row
                        ),
                        None,
                    ),
                )


def locate_grid(image, profile=None, trace=None):
    profiles = (profile,) if profile else PROFILES
    scale = min(1, profiles[0].long_edge / max(image.shape[:2]))
    reduced = cv.resize(image, None, fx=scale, fy=scale, interpolation=cv.INTER_AREA)
    angle = skew_angle(reduced, profiles[0].max_skew)
    aligned = rotate(reduced, angle)
    mask = adaptive_ink(cv.cvtColor(aligned, cv.COLOR_BGR2GRAY))
    candidates = []
    stages = dict(option_columns=0, labeled_columns=0, rows=0)
    for turn in range(4):
        ink = np.ascontiguousarray(np.rot90(mask, turn))
        height, width = ink.shape
        horizontal = cv.morphologyEx(
            ink, cv.MORPH_OPEN, np.ones((1, max(9, width // 37)), np.uint8)
        )
        vertical = cv.morphologyEx(ink, cv.MORPH_OPEN, np.ones((max(9, height // 30), 1), np.uint8))
        checked = []
        for profile in profiles:
            projection = np.count_nonzero(vertical, axis=0)
            stages["option_columns"] += sum(
                1 for _ in option_columns(peaks(projection, height * 0.20), width, profile)
            )
            for xs, label_x in column_candidates(vertical, profile):
                stages["labeled_columns"] += 1
                for ys, score, bottom in row_candidates(horizontal, vertical, xs, profile):
                    stages["rows"] += 1
                    label_support = np.mean(
                        np.any(vertical[ys[0] : ys[-1], max(0, label_x - 5) : label_x + 6], axis=1)
                    )
                    if trace:
                        checked.append(
                            {
                                "profile": profile.version,
                                "columns": xs,
                                "rows": ys,
                                "label_support": round(float(label_support), 3),
                                "accepted_for_comparison": bool(label_support > 0.65),
                            }
                        )
                    if label_support > 0.65:
                        candidates.append(
                            (score + label_support, turn, xs, ys, label_x, bottom, profile)
                        )
        if trace:
            trace("grade-com-borda", turn, aligned, ink, horizontal, vertical, checked)
    if not candidates:
        return locate_incomplete_grid(image, reduced, angle, profiles, stages, trace)
    candidates.sort(reverse=True, key=lambda item: item[0])
    best, turn, xs, ys, label_x, bottom, profile = candidates[0]
    for score, other_turn, other_xs, other_ys, _, _, other_profile in candidates[1:]:
        distinct = (
            other_turn != turn
            or other_profile != profile
            or max(abs(a - b) for a, b in zip(xs, other_xs)) > 8
            or max(abs(a - b) for a, b in zip(ys, other_ys)) > 8
        )
        if best - score < 0.35 and distinct:
            code = (
                "ambiguous_orientation"
                if other_turn != turn
                else "ambiguous_profile"
                if other_profile != profile
                else "ambiguous_grid"
            )
            raise GeometryError("A posição, a orientação ou o modelo da grade ficou ambíguo.", code)
    h, w = reduced.shape[:2]
    matrix = cv.getRotationMatrix2D((w / 2, h / 2), angle, 1)
    if not cells_inside_source(xs, ys, turn, (h, w), matrix, (h, w)):
        raise GeometryError("A digitalização cortou parte das células de votação.", "clipped_cells")
    full = np.ascontiguousarray(np.rot90(rotate(image, angle), turn))
    small = np.rot90(mask, turn)
    fx, fy = full.shape[1] / small.shape[1], full.shape[0] / small.shape[0]
    return Grid(
        full,
        adaptive_ink(cv.cvtColor(full, cv.COLOR_BGR2GRAY)),
        tuple(round(x * fx) for x in xs),
        tuple(round(y * fy) for y in ys),
        round(label_x * fx),
        round(bottom * fy) if bottom else None,
        profile,
        geometry_details("grade-com-borda", angle, turn, xs, ys, round(best, 3)),
    )


def geometry_details(strategy, angle, turn, xs, ys, score, **evidence):
    return {
        "strategy": strategy,
        "skew_degrees": round(angle, 3),
        "quarter_turns": turn,
        "columns": xs,
        "rows": ys,
        "score": score,
        **evidence,
    }


def deskew_with_padding(image, angle):
    height, width = image.shape[:2]
    center = (width / 2, height / 2)
    matrix = cv.getRotationMatrix2D(center, angle, 1)
    cosine, sine = abs(matrix[0, 0]), abs(matrix[0, 1])
    size = (
        int(np.ceil(width * cosine + height * sine)),
        int(np.ceil(height * cosine + width * sine)),
    )
    matrix[:, 2] += np.array(size) / 2 - center
    return cv.warpAffine(image, matrix, size, borderValue=(255, 255, 255)), matrix


def line_masks(ink):
    """Conecta falhas curtas e preserva segmentos menores para a projeção local."""
    h, w = ink.shape
    horizontal = cv.morphologyEx(ink, cv.MORPH_CLOSE, np.ones((1, max(3, w // 200)), np.uint8))
    vertical = cv.morphologyEx(ink, cv.MORPH_CLOSE, np.ones((max(3, h // 170), 1), np.uint8))
    return (
        cv.morphologyEx(horizontal, cv.MORPH_OPEN, np.ones((1, max(9, w // 52)), np.uint8)),
        cv.morphologyEx(vertical, cv.MORPH_OPEN, np.ones((max(9, h // 58), 1), np.uint8)),
    )


def incomplete_rows(horizontal, xs, profile, *, observed_right=None):
    left = xs[0]
    right = xs[-1] if observed_right is None else observed_right
    area = horizontal[:, left:right]
    band = max(2, round((right - left) * 0.0015))
    area = cv.dilate(area, np.ones((2 * band + 1, 1), np.uint8))
    projection = np.count_nonzero(area, axis=1) / (right - left)
    # Mantém o pico na linha impressa quando a banda gera patamares.
    exact = np.count_nonzero(horizontal[:, left:right], axis=1) / (right - left)
    projection = projection * 0.82 + exact * 0.18
    ys = peaks(projection, 0.31)
    step = (xs[-1] - left) / 5
    for first in ys:
        for second in ys:
            row = (second - first) / profile.first_row_ratio
            if not step * profile.row_to_column_min <= row <= step * profile.row_to_column_max:
                continue
            expected = (first, *(second + row * i for i in range(8)))
            matched = tuple(min(ys, key=lambda y: abs(y - target)) for target in expected)
            if (
                len(set(matched)) != 9
                or max(abs(y - t) for y, t in zip(matched, expected)) > row * 0.24
            ):
                continue
            support = projection[list(matched)]
            if min(support[0], support[-1]) < 0.50 or np.median(support) < 0.59:
                continue
            bottom = next(
                (
                    y
                    for y in ys
                    if profile.comment_height[0] * row
                    < y - matched[-1]
                    < profile.comment_height[1] * row
                ),
                None,
            )
            yield matched, bottom, support


def option_end(ink, xs, ys):
    """Divisórias internas terminam na última linha e avançam acima da primeira."""
    row = round(median(np.diff(ys)))
    if ys[0] < row or ys[-1] + row >= ink.shape[0]:
        return 0
    short = cv.morphologyEx(ink, cv.MORPH_OPEN, np.ones((max(4, row // 4), 1), np.uint8))
    margin = max(2, row // 9)
    stops = 0
    for x in xs[1:-1]:
        before = short[ys[0] - row : ys[0] - margin, x - margin : x + margin + 1]
        after = short[ys[-1] + margin : ys[-1] + row, x - margin : x + margin + 1]
        stops += np.mean(np.any(before, axis=1)) >= 0.30 and np.mean(np.any(after, axis=1)) <= 0.30
    return int(stops)


def right_edge_intersections(horizontal, xs, ys):
    """Verifica se as horizontais chegam à borda detectada."""
    right = xs[-1]
    step = (right - xs[0]) / 5
    span = max(10, round(step * 0.08))
    clearance = max(4, round(step * 0.025))
    margin = max(2, round(median(np.diff(ys)) * 0.10))
    confirmed = 0
    for y in ys:
        patch = horizontal[y - margin : y + margin + 1, right - span : right + span]
        if patch.shape[1] != span * 2:
            continue
        filled = np.any(patch, axis=0)
        confirmed += (
            np.mean(filled[: span - clearance]) >= 0.65
            and np.mean(filled[span + clearance :]) <= 0.50
        )
    return int(confirmed)


def label_evidence(ink, xs, ys, profile):
    step = (xs[-1] - xs[0]) / 5
    left = max(0, round(xs[0] - step * profile.label_width[0]))
    right = round(xs[0] - step * 0.12)
    if right - left < step * 0.50:
        return 0
    count = 0
    for top, bottom in zip(ys, ys[1:]):
        margin = max(2, round((bottom - top) * 0.14))
        density = np.mean(ink[top + margin : bottom - margin, left:right] != 0)
        count += 0.012 <= density <= 0.44
    return int(count)


def cells_inside_source(xs, ys, turn, aligned_shape, matrix, source_shape):
    height, width = aligned_shape
    points = np.array(
        [
            [(x, y), (width - 1 - y, x), (width - 1 - x, height - 1 - y), (y, height - 1 - x)][turn]
            for x in (xs[0], xs[-1])
            for y in (ys[0], ys[-1])
        ],
        dtype=float,
    )
    source = cv.transform(points[None], cv.invertAffineTransform(matrix))[0]
    h, w = source_shape
    return bool(np.all(source >= 0.5) and np.all(source <= (w - 1.5, h - 1.5)))


def locate_incomplete_grid(image, reduced, angle, profiles, stages, trace):
    aligned, matrix = deskew_with_padding(reduced, angle)
    mask = adaptive_ink(cv.cvtColor(aligned, cv.COLOR_BGR2GRAY))
    candidates = []
    counts = dict(option_columns=0, rows=0, continuous=0, labels=0, option_end=0, inside=0)
    for turn in range(4):
        ink = np.ascontiguousarray(np.rot90(mask, turn))
        horizontal, vertical = line_masks(ink)
        checked = []
        h, w = ink.shape
        projection = np.count_nonzero(vertical, axis=0)
        peaks_x = peaks(projection, h * 0.11)
        for profile in profiles:
            for xs in option_columns(peaks_x, w, profile):
                step = (xs[-1] - xs[0]) / 5
                if max(abs(width / step - 1) for width in np.diff(xs)) > 0.14:
                    continue
                counts["option_columns"] += 1
                for ys, bottom, row_support in incomplete_rows(horizontal, xs, profile):
                    counts["rows"] += 1
                    diagnostic = {"profile": profile.version, "columns": xs, "rows": ys}
                    if trace:
                        checked.append(diagnostic)
                    support = [
                        float(
                            np.mean(np.any(vertical[ys[0] : ys[-1], max(0, x - 4) : x + 5], axis=1))
                        )
                        for x in xs
                    ]
                    diagnostic["stage"] = "continuity"
                    intersections = right_edge_intersections(horizontal, xs, ys)
                    right_supported = support[-1] >= 0.10 and intersections >= 6
                    diagnostic.update(column_support=support, right_intersections=intersections)
                    if (
                        support[0] < 0.75
                        or min(support[1:-1]) < 0.48
                        or median(support) < 0.72
                        or not right_supported
                    ):
                        continue
                    counts["continuous"] += 1
                    diagnostic["stage"] = "label_evidence"
                    labels = label_evidence(ink, xs, ys, profile)
                    if labels < 6:
                        continue
                    counts["labels"] += 1
                    diagnostic["stage"] = "option_end"
                    stops = option_end(ink, xs, ys)
                    if stops < 2:
                        continue
                    counts["option_end"] += 1
                    diagnostic["stage"] = "source_bounds"
                    if not cells_inside_source(
                        xs, ys, turn, aligned.shape[:2], matrix, reduced.shape[:2]
                    ):
                        continue
                    counts["inside"] += 1
                    label_x = max(0, round(xs[0] - step * sum(profile.label_width) / 2))
                    score = float(np.mean(support) + np.mean(row_support) + labels / 8)
                    evidence = geometry_details(
                        "grade-com-borda-incompleta",
                        angle,
                        turn,
                        xs,
                        ys,
                        round(score, 3),
                        inferred=["label_border"],
                        label_rows=labels,
                        confirmed_option_ends=stops,
                        right_intersections=intersections,
                        column_support=[round(x, 3) for x in support],
                        row_support=[round(float(x), 3) for x in row_support],
                        legacy_stages=stages,
                    )
                    diagnostic.update(stage="comparison", **evidence)
                    candidates.append((score, turn, xs, ys, label_x, bottom, profile, evidence))
        if trace:
            trace("grade-com-borda-incompleta", turn, aligned, ink, horizontal, vertical, checked)
    if not candidates:
        code, message = failure_reason(counts)
        raise GeometryError(message, code, {"legacy_stages": stages, "fallback_stages": counts})
    candidates.sort(key=lambda item: item[0], reverse=True)
    best, turn, xs, ys, label_x, bottom, profile, evidence = candidates[0]
    for score, orientation, columns, rows, _, _, model, _ in candidates[1:]:
        if best - score >= 0.22:
            break
        if (orientation, columns, rows, model) != (turn, xs, ys, profile):
            code = (
                "ambiguous_orientation"
                if orientation != turn
                else "ambiguous_profile"
                if model != profile
                else "ambiguous_grid"
            )
            raise GeometryError(
                "A posição, a orientação ou o modelo da grade ficou ambíguo.",
                code,
                {"legacy_stages": stages, "fallback_stages": counts},
            )
    full_aligned, _ = deskew_with_padding(image, angle)
    full = np.ascontiguousarray(np.rot90(full_aligned, turn))
    # Os canvases arredondam o tamanho separadamente. Use os centros de ambos.
    small = np.rot90(mask, turn)
    fx, fy = (image.shape[1] / reduced.shape[1], image.shape[0] / reduced.shape[0])
    if turn % 2:
        fx, fy = fy, fx

    def x_full(x):
        return round((x - (small.shape[1] - 1) / 2) * fx + (full.shape[1] - 1) / 2)

    def y_full(y):
        return round((y - (small.shape[0] - 1) / 2) * fy + (full.shape[0] - 1) / 2)

    return Grid(
        full,
        adaptive_ink(cv.cvtColor(full, cv.COLOR_BGR2GRAY)),
        tuple(x_full(x) for x in xs),
        tuple(y_full(y) for y in ys),
        max(0, x_full(label_x)),
        y_full(bottom) if bottom is not None else None,
        profile,
        evidence,
    )


def failure_reason(counts):
    for stage, code, message in (
        (
            "option_columns",
            "columns",
            "Não foi possível identificar as seis divisórias das opções.",
        ),
        ("rows", "rows", "Não foi possível alinhar as nove linhas da grade de votos."),
        (
            "continuous",
            "continuity",
            "As divisórias das opções estão interrompidas ou pouco visíveis.",
        ),
        (
            "labels",
            "label_border",
            "A borda ou os rótulos dos indicadores não confirmam o modelo e a orientação.",
        ),
        ("option_end", "grid_extent", "Não foi possível confirmar o fim das oito linhas de votos."),
        ("inside", "clipped_cells", "A digitalização cortou parte das células de votação."),
    ):
        if not counts[stage]:
            return code, f"Grade de votos. {message}"


def encode_crop(image):
    ok, encoded = cv.imencode(".jpg", image, [cv.IMWRITE_JPEG_QUALITY, 86])
    return encoded.tobytes() if ok else None


def blue_ink(image):
    b, g, r = cv.split(image.astype(np.int16))
    return (b - r >= 19) & (b - g >= 12) & (g < 240)


def writing_masks(grid):
    ink = grid.ink.copy()
    width = median(np.diff(grid.xs))
    band = max(2, round(width * 0.027))
    horizontal = cv.morphologyEx(ink, cv.MORPH_OPEN, np.ones((1, round(width * 1.4)), np.uint8))
    vertical = cv.morphologyEx(ink, cv.MORPH_OPEN, np.ones((round(width * 0.7), 1), np.uint8))
    rules = cv.dilate(cv.bitwise_or(horizontal, vertical), np.ones((3, 3), np.uint8))
    ink[rules != 0] = 0
    for y in grid.ys:
        ink[max(0, y - band) : y + band + 1] = 0
    for x in grid.xs:
        ink[:, max(0, x - band) : x + band + 1] = 0
    blue = blue_ink(grid.image)
    return blue, (ink != 0) & ~blue


FEATURES = (
    "score",
    "density",
    "blue_density",
    "spread",
    "centrality",
    "core_density",
    "compactness",
    "border_residue",
    "compact_particle",
    "aligned_neighbor",
    "near_rule",
)
(
    SCORE,
    DENSITY,
    BLUE_DENSITY,
    SPREAD,
    CENTRALITY,
    _CORE_DENSITY,
    COMPACTNESS,
    BORDER,
    PARTICLE,
    NEIGHBOR,
    RULE,
) = range(len(FEATURES))


def border_fragment(points, outside, length):
    if len(points) == 0 or np.ptp(points) >= length * 0.44:
        return False
    near_start = points.min() < length * 0.09 and points.max() < length * 0.45
    near_end = points.max() > length * 0.91 and points.min() > length * 0.55
    return (near_start and outside[0]) or (near_end and outside[1])


def has_local_branches(depth, transverse):
    depth = depth - depth.min()
    bins = int(depth.max()) + 1
    first = np.full(bins, transverse.max(), dtype=int)
    last = np.full(bins, transverse.min(), dtype=int)
    np.minimum.at(first, depth, transverse)
    np.maximum.at(last, depth, transverse)
    counts = np.bincount(depth, minlength=bins)
    # Cortes paralelos à divisória que contêm duas partes separadas são evidência de
    # forma própria. Preserva, por exemplo, laços encostados em respostas vizinhas.
    occupied = counts > 0
    return np.mean((last - first + 1 - counts)[occupied] >= 3) >= 0.27


def attribute_blue_strokes(grid, blue, dark):
    """Retira uma ponta contínua quando o corpo do traço pertence à célula vizinha."""
    x0, y0 = grid.xs[0], grid.ys[0]
    region = np.s_[y0 : grid.ys[-1], x0 : grid.xs[-1]]
    columns, rows = np.asarray(grid.xs) - x0, np.asarray(grid.ys) - y0
    area = blue[region]
    _, labels, stats, _ = cv.connectedComponentsWithStats(area.astype(np.uint8))
    removed = np.zeros(area.shape, dtype=bool)
    for label, (left, top, width, height, pixels) in enumerate(stats[1:], 1):
        if pixels < 10:
            continue
        crosses_row = np.any((rows[1:-1] > top) & (rows[1:-1] < top + height))
        crosses_column = np.any((columns[1:-1] > left) & (columns[1:-1] < left + width))
        if not (crosses_row or crosses_column):
            continue
        y, x = np.where(labels[top : top + height, left : left + width] == label)
        y += top
        x += left
        cell_rows = np.searchsorted(rows, y, side="right") - 1
        cell_cols = np.searchsorted(columns, x, side="right") - 1
        cells = cell_rows * 5 + cell_cols
        counts = np.bincount(cells, minlength=(len(rows) - 1) * 5)
        owner = int(np.argmax(counts))
        owner_row, owner_col = divmod(owner, 5)
        main = cells == owner
        for index in np.flatnonzero(counts):
            row, col = divmod(index, 5)
            if abs(row - owner_row) + abs(col - owner_col) != 1:
                continue
            if counts[owner] < 2 * counts[index]:
                continue
            fragment = cells == index
            if row != owner_row:
                axis, bounds, current, neighbor = y, rows, row, owner_row
            else:
                axis, bounds, current, neighbor = x, columns, col, owner_col
            edge = bounds[max(current, neighbor)]
            depth = np.max(np.abs(axis[fragment] - edge)) / (bounds[current + 1] - bounds[current])
            main_depth = np.max(np.abs(axis[main] - edge)) / (
                bounds[neighbor + 1] - bounds[neighbor]
            )
            transverse = x if row != owner_row else y
            if (
                depth <= 0.64
                and main_depth >= 0.48
                and main_depth - depth >= 0.09
                and not has_local_branches(axis[fragment], transverse[fragment])
            ):
                removed[y[fragment], x[fragment]] = True
    if not removed.any():
        return blue, dark
    blue, dark = blue.copy(), dark.copy()
    blue[region] &= ~removed
    # Também retira a franja escura de um pixel do mesmo traço colorido.
    fringe = cv.dilate(removed.astype(np.uint8), np.ones((3, 3), np.uint8))
    dark[region] &= fringe == 0
    return blue, dark


def aligned_neighbor(blue, grid, row, left, width, x, y):
    """Mede apoio para um fragmento que se aproxima da linha entre indicadores."""
    top, bottom = grid.ys[row : row + 2]
    height = bottom - top
    support = 0.0
    for step, depth in ((-1, y), (1, height - 1 - y)):
        neighbor = row + step
        if not 0 <= neighbor < len(grid.ys) - 1 or depth.min() > height * 0.16:
            continue
        # Compara os pixels junto à divisa, tolerando uma pequena lacuna na captura.
        tips = x[depth <= height * 0.20]
        margin = max(2, round(width * 0.025))
        start = left + max(0, tips.min() - margin)
        end = left + min(width, tips.max() + margin + 1)
        y0, y1 = grid.ys[neighbor : neighbor + 2]
        area = blue[y0:y1, start:end]
        if step < 0:
            area = area[::-1]
        near = max(2, round(len(area) * 0.18))
        if area[:near].any() and area[len(area) // 3 :].any():
            support = max(support, float(area.sum() / len(x)))
    return support


def near_printed_rule(mask, w, h):
    """Maior ocupação linear em faixas estreitas junto ao perímetro da célula."""
    thickness = max(1, round(h * 0.06))
    margin_y = max(thickness, round(h * 0.21))
    margin_x = max(thickness, round(w * 0.065))
    horizontal = max(
        mask[y : y + thickness].any(axis=0).sum() / w
        for y in (*range(margin_y), *range(h - margin_y, h - thickness + 1))
    )
    vertical = max(
        mask[:, x : x + thickness].any(axis=1).sum() / h
        for x in (*range(margin_x), *range(w - margin_x, w - thickness + 1))
    )
    return max(horizontal, vertical)


def cell_features(grid, profile, masks=None):
    blue, dark = masks if masks is not None else writing_masks(grid)
    source_blue = blue
    blue, dark = attribute_blue_strokes(grid, blue, dark)
    total = len(grid.ys) - 1
    cells = np.zeros((total, 5, len(FEATURES)))
    min_area = max(6, round(median(np.diff(grid.xs)) * 0.036))
    # Recorta primeiro para evitar colar votos consecutivos em um mesmo componente.
    for row, (top, bottom) in enumerate(zip(grid.ys, grid.ys[1:])):
        for col, (left, right) in enumerate(zip(grid.xs, grid.xs[1:])):
            region = np.s_[top:bottom, left:right]
            color = blue[region]
            w, h = right - left, bottom - top
            window = np.s_[round(h * 0.15) : round(h * 0.85), round(w * 0.08) : round(w * 0.92)]
            _, labels, stats, _ = cv.connectedComponentsWithStats(
                (color | dark[region]).astype(np.uint8)
            )
            selected = []
            discarded = 0
            pad_x, pad_y = max(2, round(w * 0.06)), max(2, round(h * 0.16))
            for index in np.flatnonzero(stats[1:, cv.CC_STAT_AREA] >= min_area) + 1:
                y, x = np.where(labels == index)
                x_slice = slice(left + x.min(), left + x.max() + 1)
                y_slice = slice(top + y.min(), top + y.max() + 1)
                outside_y = (
                    blue[max(0, top - pad_y) : top, x_slice].any(),
                    blue[bottom : bottom + pad_y, x_slice].any(),
                )
                outside_x = (
                    blue[y_slice, max(0, left - pad_x) : left].any(),
                    blue[y_slice, right : right + pad_x].any(),
                )
                if border_fragment(y, outside_y, h) or border_fragment(x, outside_x, w):
                    discarded += len(y)
                else:
                    selected.append(index)
            cells[row, col, BORDER] = discarded / (w * h)
            mask = np.isin(labels, selected)
            ys, xs = np.where(mask)
            if not len(xs):
                continue
            core = np.mean(mask[window])
            density = len(xs) / (w * h)
            x_span, y_span = (np.ptp(xs) + 1) / w, (np.ptp(ys) + 1) / h
            centrality = max(0, 1 - 1.5 * np.hypot(xs.mean() / w - 0.5, ys.mean() / h - 0.5))
            score = core * (0.65 + 0.35 * centrality)
            cell = cells[row, col]
            cell[:BORDER] = (
                score,
                density,
                np.mean(color & mask),
                max(x_span, y_span),
                centrality,
                core,
                density / (x_span * y_span),
            )
            if score < profile.strong or max(x_span, y_span) < 0.12 or centrality < 0.30:
                continue
            if cell[BLUE_DENSITY] < density * 0.55:
                cell[RULE] = near_printed_rule(mask & ~color, w, h)
            dominant = max(selected, key=lambda index: stats[index, cv.CC_STAT_AREA])
            _, _, part_w, part_h, part_area = stats[dominant]
            if part_w <= w * 0.075 and part_h <= h * 0.27:
                cell[PARTICLE] = part_area / (part_w * part_h)
            part_y, part_x = np.where((labels == dominant) & color)
            if len(part_x) >= max(min_area, len(xs) * 0.55):
                cell[NEIGHBOR] = aligned_neighbor(source_blue, grid, row, left, w, part_x, part_y)
    return cells


def classify_row(cells, profile):
    confirmed = [
        option
        for option, cell in zip(OPTIONS, cells, strict=True)
        if cell[SCORE] >= profile.strong and cell[SPREAD] >= 0.12 and cell[CENTRALITY] >= 0.30
    ]
    detected = [
        option for option, cell in zip(OPTIONS, cells, strict=True) if cell[SCORE] >= profile.weak
    ]
    erasures = []
    if len(confirmed) >= 2:
        by_option = dict(zip(OPTIONS, cells, strict=True))
        for option in confirmed:
            cell = by_option[option]
            other_density = max(by_option[other][DENSITY] for other in confirmed if other != option)
            if (
                cell[DENSITY] >= 0.105
                and cell[COMPACTNESS] >= 0.21
                and cell[DENSITY] >= 3 * other_density
            ):
                erasures.append(option)
        confirmed = [option for option in confirmed if option not in erasures]
    suggestion = next(iter(confirmed), None)
    rule = None
    if not detected:
        state, reason, code = "blank", "Sem traço relevante no espaço das opções.", "blank"
        border_cells = [
            option for option, cell in zip(OPTIONS, cells, strict=True) if cell[BORDER] >= 0.012
        ]
        if border_cells:
            detected = border_cells
            state, reason, code = "pending", "A tinta da divisa pode conter uma marcação.", "edge"
    elif suggestion and detected[0] == suggestion:
        state, reason, code = "valid", "Traço com extensão e posição compatíveis.", "single"
        if len(confirmed) > 1:
            cell = by_option[suggestion]
            competitor = max(by_option[other][DENSITY] for other in confirmed[1:])
            if cell[RULE] >= 0.36 and cell[DENSITY] <= 0.030:
                state, code = "pending", "printed_rule"
                reason = "O traço da opção mais favorável coincide com a linha impressa."
            elif cell[NEIGHBOR] >= 0.45 and cell[DENSITY] <= 0.032:
                state, code = "pending", "neighbor_ink"
                reason = "O traço da opção mais favorável pode pertencer ao indicador vizinho."
            elif cell[PARTICLE] >= 0.44 and cell[DENSITY] <= min(0.012, competitor * 0.55):
                state, code = "pending", "compact_particle"
                reason = "A opção mais favorável contém um ponto compacto de origem incerta."
            else:
                rule = BEST_MARKED_RULE
                reason, code = (
                    "Prevaleceu a melhor opção entre as marcações confirmadas.",
                    "multiple",
                )
            if state == "pending":
                # A hipótese permanece em detectadas; não a confirme ou aplique a regra.
                confirmed = confirmed[1:]
                suggestion = confirmed[0]
        else:
            cell = cells[tuple(OPTIONS).index(suggestion)]
            if cell[DENSITY] >= 0.023 and cell[SPREAD] <= 0.75 and cell[COMPACTNESS] >= 0.73:
                state, code = "pending", "possible_erasure"
                reason = "Marca compacta incomum, com possível rasura."
                suggestion = None
    else:
        state, code = "pending", "multiple_uncertain" if len(detected) > 1 else "weak"
        reason = "Há traços em mais de uma opção e a dúvida pode mudar o voto."
        if detected[0] in erasures:
            code = "possible_erasure"
            reason = "Traço muito denso em uma opção mais favorável, com possível rasura."
        elif code == "weak":
            cell = cells[tuple(OPTIONS).index(detected[0])]
            if cell[CENTRALITY] < 0.42 or cell[SCORE] < cell[DENSITY] * 0.48:
                code, reason = "edge", "Traço próximo da divisa da célula."
            elif cell[DENSITY] >= 0.035:
                code, reason = "possible_erasure", "Traço denso e fragmentado, com possível rasura."
            else:
                reason = "Marcação única fraca ou parcial."
    return dict(
        state=state,
        reason=reason,
        reason_code=code,
        suggested=suggestion,
        detected=detected,
        confirmed=confirmed,
        rule=rule,
        score=round(float(max(cells[:, SCORE])), 5),
        features=[
            dict(zip(FEATURES, (round(float(value), 5) for value in cell), strict=True))
            for cell in cells
        ],
    )


def comments(grid):
    if grid.comment_bottom is None:
        return "unreadable", None
    top, bottom = grid.ys[-1], grid.comment_bottom
    left, right = grid.label_x, grid.xs[-1]
    height = bottom - top
    full = grid.image[top + 3 : bottom - 3, left + 3 : right - 3]
    blue = blue_ink(full)
    gray = adaptive_ink(cv.cvtColor(full, cv.COLOR_BGR2GRAY))
    rules = cv.morphologyEx(
        gray, cv.MORPH_OPEN, np.ones((1, max(15, gray.shape[1] // 7)), np.uint8)
    )
    gray[rules != 0] = 0
    margin = round(height * 0.12)
    label_height = 0.38 if grid.profile.version == PROFILE.version else 0.32
    label_width = 0.40 if grid.profile.version == PROFILE.version else 0.24
    blue[:margin] = False
    gray[:margin] = 0
    gray[: round(height * label_height), : round(full.shape[1] * label_width)] = 0
    lower_blue = blue[round(height * label_height) :]
    split = round(full.shape[1] * label_width)
    upper_right = blue[:, split:]
    upper_left = blue[: round(height * label_height), :split]
    _, _, components, _ = cv.connectedComponentsWithStats(upper_left.astype(np.uint8))
    scale = (grid.xs[-1] - grid.xs[0]) / 600
    present = (
        max(np.sum(lower_blue), np.sum(upper_right)) >= 40 * scale**2
        or max(components[1:, cv.CC_STAT_AREA], default=0) >= 26 * scale**2
        or np.mean(gray != 0) >= 0.013
    )
    return ("possible" if present else "none"), encode_crop(full)


def read_grid(grid):
    answers = []
    for row, features in enumerate(cell_features(grid, grid.profile)):
        answer = classify_row(features, grid.profile)
        y1, y2 = grid.ys[row : row + 2]
        answer["crop"] = encode_crop(grid.image[y1 : y2 + 1, grid.label_x : grid.xs[-1] + 1])
        answers.append(answer)
    comment_status, comment_crop = comments(grid)
    return answers, comment_status, comment_crop


def recognize(image, profile=None):
    return read_grid(locate_grid(image, profile))
