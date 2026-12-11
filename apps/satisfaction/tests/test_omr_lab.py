import cv2 as cv
import numpy as np
import pytest

from satisfaction_domain import omr
from satisfaction_domain.omr_engine import (
    HYBRID_VERSION,
    PREVIOUS_HYBRID,
    algorithm_version,
    recognize_grid,
)
from satisfaction_domain.omr_geometry import locate_by_endpoints, right_endpoints
from satisfaction_domain.omr_strokes import bridge_masks, read_bridged

from synthetic_pdf import BLUE, form


def test_operational_selection_keeps_rc1_in_homologation(monkeypatch):
    monkeypatch.setenv("GAUCHA_HOMOLOGATION", "0")
    monkeypatch.setenv("GAUCHA_OMR_ENGINE", PREVIOUS_HYBRID)
    assert algorithm_version() == omr.ALGORITHM
    monkeypatch.setenv("GAUCHA_HOMOLOGATION", "1")
    assert algorithm_version() == PREVIOUS_HYBRID

    monkeypatch.setenv("GAUCHA_HOMOLOGATION", "0")
    monkeypatch.setenv("GAUCHA_OMR_ENGINE", HYBRID_VERSION)
    assert algorithm_version() == HYBRID_VERSION
    small = form([(0, 2, BLUE, "x")], mono=True)
    page = cv.copyMakeBorder(small, 200, 400, 510, 820, cv.BORDER_CONSTANT, value=(255,) * 3)
    assert recognize_grid(page).geometry["content_window"]


@pytest.mark.parametrize("mono", (False, True))
def test_outer_border_ends_are_observed_at_each_row(mono):
    ink = np.zeros((260, 660), dtype=np.uint8)
    columns = (100, 200, 300, 400, 500, 600)
    rows = (40 if mono else 22, *range(60, 201, 20))
    for i, y in enumerate(rows):
        ink[y, 100 : 605 - i] = 255
    assert right_endpoints(ink, columns, rows) == list(range(604, 595, -1))
    assert not right_endpoints(ink[:, :600], columns, rows)
    assert not right_endpoints(ink * 0, columns, rows)


@pytest.mark.parametrize("mono", (False, True))
@pytest.mark.parametrize("gray,scale", ((False, 1), (True, 1.4)))
def test_stroke_experiment_keeps_blank_and_independent_marks(mono, gray, scale):
    image = form(
        [(0, 1, BLUE, "check"), (2, 2, BLUE, "x"), (2, 3, BLUE, "long")],
        mono=mono,
        skew=1.7,
        shift=(10, -22),
    )
    if gray:
        image = cv.cvtColor(cv.cvtColor(image, cv.COLOR_BGR2GRAY), cv.COLOR_GRAY2BGR)
    image = cv.resize(image, None, fx=scale, fy=scale)
    grid = locate_by_endpoints(image)
    baseline = omr.read_grid(grid)[0]
    result = read_bridged(grid)
    assert result[0]["suggested"] == "satisfeito"
    assert result[7]["state"] == "blank"
    assert result[2]["confirmed"] == ["razoavel", "insatisfeito"]
    assert [r["state"] for r in result] == [r["state"] for r in baseline]
    real_blue, _ = omr.writing_masks(grid)
    experimental_blue, _ = bridge_masks(grid)
    assert not np.any(experimental_blue & ~real_blue)


@pytest.mark.parametrize("mono", (False, True))
def test_grid_voting_survives_missing_right_rule_but_rejects_a_cropped_option(mono):
    image = form([(0, 4, BLUE, "check")], mono=mono)
    rows = (272 if mono else 252, *range(292, 433, 20))
    for top, bottom in zip(rows, rows[1:]):
        image[top + 2 : bottom - 1, 823:828] = 255
    with pytest.raises(omr.GeometryError):
        omr.locate_grid(image)
    grid = locate_by_endpoints(image)
    assert grid.geometry["strategy"] == "borda-por-fins-de-linha"
    assert abs(grid.xs[-1] - 825) <= 2
    assert omr.read_grid(grid)[0][0]["suggested"] == "muito_insatisfeito"
    with pytest.raises(omr.GeometryError):
        locate_by_endpoints(image[:, :793])


@pytest.mark.parametrize("scale", (1, 2))
def test_hybrid_confirms_five_options_when_outer_divider_is_faint(scale, monkeypatch):
    from satisfaction_domain.omr_engine import (
        HYBRID_VERSION,
        PREVIOUS_HYBRID,
        hybrid_rows,
        locate_hybrid,
    )

    image = form([(0, 4, BLUE, "check"), (3, 1, BLUE, "x")], mono=True)
    image[205:500, 823:829] = 255
    for y in range(272, 433, 20):
        cv.line(image, (820, y), (825, y), (26, 25, 25), 2)
    image = cv.resize(image, None, fx=scale, fy=scale, interpolation=cv.INTER_LINEAR)
    monkeypatch.setenv("GAUCHA_HOMOLOGATION", "1")
    monkeypatch.setenv("GAUCHA_OMR_ENGINE", PREVIOUS_HYBRID)
    with pytest.raises(omr.GeometryError):
        locate_hybrid(image)

    monkeypatch.setenv("GAUCHA_OMR_ENGINE", HYBRID_VERSION)
    grid = locate_hybrid(image)
    assert grid.geometry["core_recovery"]
    assert grid.geometry["complete_rows"] >= 7
    rows = hybrid_rows(grid)
    assert [row["suggested"] for row in rows] == [
        "muito_insatisfeito",
        None,
        None,
        "satisfeito",
        None,
        None,
        None,
        None,
    ]
    assert all(row["state"] == "blank" for i, row in enumerate(rows) if i not in (0, 3))
    with pytest.raises(omr.GeometryError):
        locate_hybrid(image[:, : 810 * scale])


def test_hybrid_finds_small_form_inside_wide_white_margins(monkeypatch):
    from satisfaction_domain.omr_engine import (
        HYBRID_VERSION,
        PREVIOUS_HYBRID,
        hybrid_rows,
        locate_hybrid,
    )

    small = form([(0, 2, BLUE, "x")], mono=True)
    page = cv.copyMakeBorder(small, 200, 400, 510, 820, cv.BORDER_CONSTANT, value=(255,) * 3)
    monkeypatch.setenv("GAUCHA_HOMOLOGATION", "1")
    monkeypatch.setenv("GAUCHA_OMR_ENGINE", PREVIOUS_HYBRID)
    with pytest.raises(omr.GeometryError):
        locate_hybrid(page)
    monkeypatch.setenv("GAUCHA_OMR_ENGINE", HYBRID_VERSION)
    grid = locate_hybrid(page)
    assert grid.geometry["content_window"]
    assert hybrid_rows(grid)[0]["suggested"] == "razoavel"
    assert hybrid_rows(grid)[1]["state"] == "blank"


def test_hybrid_reports_probable_cut_with_json_serializable_evidence():
    import json
    from contextlib import closing

    from pypdfium2 import PdfDocument

    from satisfaction_domain.omr_engine import locate_hybrid
    from satisfaction_domain.pdf_process import render_page

    from synthetic_pdf import pdf_bytes

    image = form([(0, 4, BLUE, "check")], mono=True)[:, :793]
    with (
        PdfDocument(pdf_bytes([image])) as doc,
        closing(doc[0]) as page,
        closing(render_page(page)) as raster,
        pytest.raises(omr.GeometryError) as caught,
    ):
        locate_hybrid(raster.to_numpy())
    assert caught.value.code == "clipped_cells"
    assert json.loads(json.dumps(caught.value.evidence))["suspected_missing"] == "last_option"


def test_chromatic_review_preserves_votes_without_a_second_similar_trace():
    from satisfaction_domain.omr_engine import review_chromatic_residue

    grid = omr.locate_grid(form(mono=True))
    dark = np.zeros(grid.ink.shape, dtype=bool)
    y = grid.ys[0] + 5
    for col in (0, 2):
        x = grid.xs[col] + 30
        grid.image[y : y + 3, x : x + 6] = (166, 195, 223)
        dark[y : y + 3, x : x + 6] = True

    def answer():
        return {
            "state": "valid",
            "suggested": "muito_satisfeito",
            "rule": omr.BEST_MARKED_RULE,
            "detected": ["muito_satisfeito", "razoavel", "muito_insatisfeito"],
            "confirmed": ["muito_satisfeito", "razoavel", "muito_insatisfeito"],
            "features": [
                {"density": density, "blue_density": blue}
                for density, blue in ((0.009, 0), (0, 0), (0.008, 0), (0, 0), (0.060, 0.060))
            ],
        }

    row = answer()
    review_chromatic_residue(grid, 0, row, dark)
    assert row["state"] == "pending"
    assert row["confirmed"] == ["muito_insatisfeito"]
    assert row["detected"] == answer()["detected"]
    assert row["rule"] is None
    dark[:, grid.xs[2] : grid.xs[3]] = False
    row = answer()
    review_chromatic_residue(grid, 0, row, dark)
    assert row == answer()
