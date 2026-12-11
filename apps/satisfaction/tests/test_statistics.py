import pytest

from satisfaction_domain.catalog import OPTIONS
from satisfaction_domain.statistics import summarize


@pytest.mark.parametrize(
    "option,expected",
    [(option, 100 if index < 2 else 0) for index, option in enumerate(OPTIONS)],
)
def test_favorable_options(option, expected):
    assert summarize([("valid", option, 1)]).satisfaction == expected


def test_weighting_and_answer_statuses():
    result = summarize(
        [
            ("valid", "muito_satisfeito", 1),
            ("valid", "muito_insatisfeito", 9),
            ("blank", None, 2),
            ("pending", None, 3),
            ("invalid", None, 4),
            ("excluded", None, 1),
        ]
    )
    assert result.satisfaction == 10
    assert result.valid == 10
    assert (result.blank, result.pending, result.invalid, result.excluded) == (2, 3, 4, 1)
    assert result.pending_percent == 15


def test_indicator_distribution_has_five_levels_and_excludes_nonvotes():
    result = summarize(
        [("valid", option, count) for option, count in zip(OPTIONS, (12, 10, 7, 3, 0), strict=True)]
        + [("blank", None, 1), ("pending", None, 2), ("invalid", None, 3), ("excluded", None, 4)]
    )
    assert list(result.distribution) == list(OPTIONS)
    assert list(result.distribution.values()) == [12, 10, 7, 3, 0]
    assert sum(result.distribution.values()) == result.valid == 32
    assert result.satisfaction == 68.75
    empty = summarize([("blank", None, 8)])
    assert empty.satisfaction is None and empty.valid == 0
    assert empty.distribution == dict.fromkeys(OPTIONS, 0)
