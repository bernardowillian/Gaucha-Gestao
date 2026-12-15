import pytest

from sat05_worker import WorkError, answer_result, page_result


@pytest.mark.parametrize("suggested", [{"option": "satisfeito"}, ["satisfeito"], 1])
def test_rejects_malformed_suggested_option(suggested):
    with pytest.raises(WorkError, match="^malformed$"):
        answer_result({"state": "valid", "suggested": suggested}, "pratos_dia")


def test_rejects_malformed_comment_status():
    with pytest.raises(WorkError, match="^malformed$"):
        page_result({"geometry": "columns", "comment_status": {"possible": True}}, 1)
