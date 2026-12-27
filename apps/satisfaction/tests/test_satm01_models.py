import pytest

from sat05_worker import WorkError, page_result
from satisfaction_domain import omr, omr_model02
from satisfaction_domain.catalog import DEFAULT_MODEL, MODELS
from satisfaction_domain.isolated_pdf import ENGINE, ENGINES, read_isolated


def result(model, rows=None):
    size = len(MODELS[model]) if rows is None else rows
    return {"rows": [{}] * size, "algorithm_version": ENGINES[model]}


def test_each_model_has_its_own_catalog_and_engine():
    assert set(MODELS) == set(ENGINES)
    assert ENGINES[DEFAULT_MODEL] == ENGINE
    assert ENGINES["modelo_02"] == omr_model02.ALGORITHM
    codes = [code for model in MODELS.values() for code, _ in model]
    assert len(codes) == len(set(codes)) == 18


@pytest.mark.parametrize("model", MODELS)
def test_worker_accepts_only_the_engine_and_size_of_the_research_model(model):
    assert page_result(result(model), 1, model)["algorithm"] == ENGINES[model]
    other = next(name for name in MODELS if name != model)
    for wrong in (result(other), result(model, rows=len(MODELS[other]))):
        with pytest.raises(WorkError, match="malformed"):
            page_result(wrong, 1, model)


def test_reader_refuses_an_unknown_model(tmp_path):
    with pytest.raises(Exception, match="(?i)modelo"):
        source = tmp_path / "x.pdf"
        source.write_bytes(b"%PDF-1.7")
        read_isolated(source, 1, model="modelo_03")


@pytest.mark.parametrize(
    ("spread", "density", "state"),
    [(0.22, 0.014, "pending"), (0.70, 0.014, "valid"), (0.22, 0.10, "valid")],
)
def test_model02_small_mark_goes_to_review(spread, density, state):
    features = [{"spread": 0.0, "density": 0.0}] * 5
    features[1] = {"spread": spread, "density": density}
    answer = {"state": "valid", "suggested": list(omr.OPTIONS)[1], "features": features}
    omr_model02.review_small_mark(answer)
    assert answer["state"] == state


@pytest.mark.parametrize(("minor", "state"), [(0.03, "pending"), (0.09, "valid")])
def test_model02_stroke_tip_over_the_divider_goes_to_review(minor, state):
    features = [{"spread": 0.7, "density": 0.0} for _ in range(5)]
    features[3]["density"], features[4]["density"] = minor, 0.10
    options = list(omr.OPTIONS)
    answer = {
        "state": "valid",
        "suggested": options[3],
        "confirmed": options[3:],
        "features": features,
    }
    omr_model02.review_crossing_mark(answer)
    assert answer["state"] == state
