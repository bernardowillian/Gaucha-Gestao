from itertools import combinations

import cv2 as cv
import numpy as np
import pytest

from satisfaction_domain.catalog import OPTIONS
from satisfaction_domain.omr import (
    BEST_MARKED_RULE,
    FEATURES,
    MONO,
    PROFILE,
    GeometryError,
    Grid,
    attribute_blue_strokes,
    classify_row,
    deskew_with_padding,
    locate_grid,
    recognize,
)

from synthetic_pdf import BLACK, BLUE, YS, form


@pytest.mark.parametrize("rotation,skew", [(0, 0), (1, 2.7), (2, -3.7), (3, 1.5)])
def test_catalog_order_rotation_and_shift(rotation, skew):
    marks = [
        (row, row, BLUE if row % 2 else BLACK, "long" if row == 0 else "x") for row in range(5)
    ]
    rows, comment, crop = recognize(form(marks, rotation=rotation, skew=skew, shift=(15, -11)))
    assert [row["suggested"] for row in rows[:5]] == list(OPTIONS)
    assert [row["state"] for row in rows] == ["valid"] * 5 + ["blank"] * 3
    assert comment == "none"
    assert crop.startswith(b"\xff\xd8")


def test_double_marks_rasure_boundary_and_comment():
    image = form(
        [
            (2, 1, BLUE, "x"),
            (2, 3, BLACK, "x"),
            (4, 2, BLACK, "erased"),
            (6, 4, BLUE, "boundary"),
        ],
        comment=True,
    )
    rows, comment, _ = recognize(image)
    assert rows[2]["state"] == "valid"
    assert rows[2]["detected"] == ["satisfeito", "insatisfeito"]
    assert rows[2]["suggested"] == "satisfeito"
    assert rows[2]["rule"] == BEST_MARKED_RULE
    assert rows[2]["crop"].startswith(b"\xff\xd8")
    assert rows[4]["state"] in ("valid", "pending")
    assert not (rows[6]["state"] == rows[7]["state"] == "valid")
    assert comment == "possible"


def test_missing_grid_fails_closed():
    with pytest.raises(GeometryError, match="[Gg]rade"):
        recognize(np.full((600, 900, 3), 255, np.uint8))


def test_secondary_fragment_allows_suggestion_with_pending_state():
    cells = np.zeros((5, len(FEATURES)), dtype=float)
    cells[1, :6] = [0.004, 0.009, 0.008, 0.14, 0.61, 0.03]
    cells[3, :6] = [0.08, 0.09, 0.08, 0.44, 0.72, 0.10]
    decision = classify_row(cells, PROFILE)
    assert decision["detected"] == ["satisfeito", "insatisfeito"]
    assert decision["state"] == "pending"
    assert decision["suggested"] == "insatisfeito"
    assert decision["rule"] is None


COMBINATIONS = [combo for length in range(1, 6) for combo in combinations(range(5), length)]


@pytest.mark.parametrize("marked", COMBINATIONS)
def test_all_nonempty_combinations_apply_precedence(marked):
    # Amplitude crescente na direção oposta à ordem de preferência.
    cells = np.zeros((5, len(FEATURES)))
    for col in marked:
        cells[col, :6] = [0.01 * (col + 1), 0.02, 0.01, 0.5, 0.8, 0.045]
    reading = classify_row(cells, PROFILE)
    assert reading["state"] == "valid"
    assert reading["suggested"] == list(OPTIONS)[min(marked)]
    assert reading["confirmed"] == [list(OPTIONS)[col] for col in marked]
    assert reading["rule"] == (BEST_MARKED_RULE if len(marked) > 1 else None)


@pytest.mark.parametrize("mono", [False, True])
def test_profiles_recognize_distinct_rows_and_tiny_marks(mono):
    image = form(
        [
            (0, 1, (162, 132, 117), "simple"),
            (1, 1, BLUE, "check"),
            (2, 1, BLUE, "long"),
            (3, 1, BLUE, "long"),
            (5, 2, BLACK, "tiny"),
        ],
        mono=mono,
        skew=4,
        rotation=1,
    )
    grid = locate_grid(image)
    assert grid.profile == (MONO if mono else PROFILE)
    rows, comment, _ = recognize(image)
    assert [r["suggested"] for r in rows[:4]] == ["satisfeito"] * 4
    assert rows[4]["state"] != "valid"
    assert rows[5]["state"] != "blank"
    assert rows[7]["state"] == "blank"
    assert comment == "none"


def test_noise_and_neighbors_do_not_win_precedence():
    image = form([(2, 2, BLUE, "x"), (1, 0, BLUE, "boundary")])
    cv.circle(image, (505 + 25, (YS[2] + YS[3]) // 2), 1, BLUE, -1)
    rows, _, _ = recognize(image)
    assert rows[2]["state"] == "valid"
    assert rows[2]["suggested"] == "razoavel"
    assert rows[2]["confirmed"] == ["razoavel"]


@pytest.mark.parametrize("axis", [0, 1])
def test_connected_blue_tail_belongs_to_neighbor(axis):
    mask = np.zeros((120, 120), dtype=np.uint8)
    # Dois segmentos cruzam dentro da primeira célula. Só uma ponta chega à vizinha.
    cv.line(mask, (4, 3), (16, 24), 1, 2)
    cv.line(mask, (15, 3), (4, 16), 1, 2)
    cv.line(mask, (8, 34), (13, 38), 1, 1)
    if axis:
        mask = mask.T.copy()
    image = np.zeros((120, 120, 3), np.uint8)
    grid = Grid(
        image, mask, tuple(range(0, 101, 20)), (0, 20, 40, 48, 56, 64, 72, 80, 88), 0, None, MONO
    )
    blue, _ = attribute_blue_strokes(grid, mask.astype(bool), np.zeros_like(mask, dtype=bool))
    if axis:
        blue = blue.T
    assert blue[3:12, :20].any()
    assert not blue[20:27, :20].any()
    assert blue[34:39, :20].any()


def test_dense_competing_mark_requires_review_without_erasing_evidence():
    cells = np.zeros((5, len(FEATURES)))
    cells[0, :7] = [0.19, 0.16, 0.16, 0.9, 0.9, 0.2, 0.32]
    cells[2, :7] = [0.03, 0.03, 0.03, 0.5, 0.9, 0.04, 0.28]
    reading = classify_row(cells, PROFILE)
    assert reading["state"] == "pending"
    assert reading["reason_code"] == "possible_erasure"
    assert reading["suggested"] == "razoavel"
    assert reading["detected"] == ["muito_satisfeito", "razoavel"]
    assert reading["confirmed"] == ["razoavel"]
    assert reading["features"][0]["density"] == 0.16


def test_connected_loop_remains_independent_of_larger_neighboring_mark():
    mask = np.zeros((120, 120), dtype=np.uint8)
    cv.line(mask, (5, 2), (14, 19), 1, 4)
    cv.line(mask, (15, 2), (4, 17), 1, 4)
    cv.line(mask, (14, 19), (14, 22), 1, 1)
    cv.ellipse(mask, (11, 26), (6, 5), 0, 0, 360, 1, 1)
    image = np.zeros((120, 120, 3), np.uint8)
    grid = Grid(image, mask, tuple(range(0, 101, 20)), tuple(range(0, 121, 15)), 0, None, MONO)
    grid.ys = (0, 20, 40, 50, 60, 70, 80, 90, 100)
    original = mask.astype(bool)
    blue, _ = attribute_blue_strokes(grid, original, np.zeros_like(original))
    assert np.array_equal(blue[20:40, :20], original[20:40, :20])


def test_compact_erasure_alone_is_uncertain_but_can_participate_in_rule():
    image = form([(1, 0, BLUE, "blob"), (2, 0, BLUE, "blob"), (2, 3, BLACK, "x")])
    rows, _, _ = recognize(image)
    assert rows[1]["reason_code"] == "possible_erasure"
    assert rows[1]["state"] == "pending"
    assert rows[2]["state"] == "valid"
    assert rows[2]["rule"] == BEST_MARKED_RULE
    assert rows[2]["suggested"] == "muito_satisfeito"


def test_comment_near_printed_label_or_side():
    image = form()
    cv.polylines(
        image,
        [np.array([(95, 454), (105, 440), (120, 453), (142, 445)])],
        False,
        BLUE,
        3,
        cv.LINE_AA,
    )
    assert recognize(image)[1] == "possible"


@pytest.mark.parametrize("mono", [False, True])
@pytest.mark.parametrize(
    "rotation,skew,scale", [(0, 0, 1), (1, 2.2, 1.7), (2, -4.0, 0.8), (3, 8, 1)]
)
def test_cropped_label_border_keeps_all_forty_cells_aligned(mono, rotation, skew, scale):
    marks = [(row, (row + 1) % 5, BLUE if row % 2 else BLACK, "x") for row in range(8)]
    label = 285 if mono else 65
    image = form(marks, mono=mono, comment=not mono)
    # A borda desaparece, mas os rótulos e toda a área das opções continuam no raster.
    image = image[:, label + 4 :]
    if mono:
        image[495:501] = 255
    # Falhas descontínuas numa divisória e redução do contraste na impressão escura.
    for top in (305, 365, 405):
        x = 585 - label - 4
        image[top : top + 6, x - 2 : x + 3] = 255
    neutral = np.ptp(image.astype(np.int16), axis=2) <= 2
    image[neutral & (image[:, :, 0] < 70)] = 115
    image = cv.resize(image, None, fx=scale, fy=scale, interpolation=cv.INTER_LINEAR)
    image = cv.copyMakeBorder(image, 22, 9, 14, 32, cv.BORDER_CONSTANT, value=(255, 255, 255))
    if skew:
        image, _ = deskew_with_padding(image, skew)
    image = np.ascontiguousarray(np.rot90(image, rotation))
    grid = locate_grid(image)
    rows, comment, _ = recognize(image)
    assert grid.profile == (MONO if mono else PROFILE)
    assert grid.geometry["inferred"] == ["label_border"]
    assert [row["suggested"] for row in rows] == [list(OPTIONS)[col] for _, col, *_ in marks]
    assert all(row["state"] == "valid" for row in rows)
    assert comment == ("unreadable" if mono else "possible")


@pytest.mark.parametrize("mono", [False, True])
@pytest.mark.parametrize("crop", [np.s_[:, :790], np.s_[:408, :], np.s_[:, 445:]])
def test_cropped_voting_area_fails_closed(mono, crop):
    image = form([(0, 0, BLUE, "x"), (7, 4, BLACK, "x")], mono=mono)
    with pytest.raises(GeometryError, match="[Gg]rade|cortou"):
        locate_grid(np.ascontiguousarray(image[crop]))


def test_grid_without_outer_border_or_labels_is_not_enough():
    image = form(mono=True)
    image[:, :424] = 255
    with pytest.raises(GeometryError, match="grade|Grade") as result:
        locate_grid(image)
    assert result.value.code == "label_border"


def test_mono_header_does_not_shift_votes_one_indicator():
    marks = [(row, row % 5, BLUE if row % 2 else BLACK, "x") for row in range(8)]
    image = form(marks, mono=True)
    # Esta linha a duas alturas da primeira imita a primeira célula alta do colorido.
    cv.line(image, (285, 232), (825, 232), BLACK, 2)
    image = np.ascontiguousarray(image[:, 289:])
    candidates = []

    def collect(strategy, turn, _aligned, _ink, _horizontal, _vertical, checked):
        if strategy == "grade-com-borda-incompleta" and turn == 0:
            candidates.extend(checked)

    grid = locate_grid(image, trace=collect)
    assert any(
        candidate["profile"] == PROFILE.version
        and abs(candidate["rows"][-1] - 412) <= 2
        and candidate["stage"] == "option_end"
        for candidate in candidates
    )
    assert grid.profile == MONO
    assert grid.geometry["strategy"] == "grade-com-borda-incompleta"
    assert max(abs(found - expected) for found, expected in zip(grid.ys, range(272, 433, 20))) <= 2
    rows, _, _ = recognize(image)
    assert [r["suggested"] for r in rows] == [list(OPTIONS)[col] for _, col, *_ in marks]


@pytest.mark.parametrize(
    "feature,value,reason",
    [
        ("compact_particle", 0.62, "compact_particle"),
        ("aligned_neighbor", 0.80, "neighbor_ink"),
        ("near_rule", 0.55, "printed_rule"),
    ],
)
@pytest.mark.parametrize("profile", [PROFILE, MONO])
def test_ambiguous_competitor_only_blocks_when_it_can_change_the_vote(
    feature, value, reason, profile
):
    cells = np.zeros((5, len(FEATURES)))
    cells[0, :7] = [0.009, 0.008, 0.005, 0.24, 0.78, 0.013, 0.51]
    cells[2, :7] = [0.024, 0.024, 0.020, 0.43, 0.79, 0.031, 0.24]
    cells[0, FEATURES.index(feature)] = value
    reading = classify_row(cells, profile)
    assert reading["state"] == "pending"
    assert reading["reason_code"] == reason
    assert reading["suggested"] == "razoavel"
    assert reading["detected"] == ["muito_satisfeito", "razoavel"]
    assert reading["confirmed"] == ["razoavel"]
    assert reading["features"][0][feature] == value
    assert reading["rule"] is None

    cells[[0, 2]] = cells[[2, 0]]
    reading = classify_row(cells, profile)
    assert reading["state"] == "valid"
    assert reading["suggested"] == "muito_satisfeito"
