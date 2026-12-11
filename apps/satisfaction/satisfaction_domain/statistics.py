from collections import Counter
from collections.abc import Iterable

from pydantic import BaseModel

from .catalog import OPTIONS


class Counts(BaseModel):
    valid: int
    blank: int
    pending: int
    invalid: int
    excluded: int
    pending_percent: float | None
    satisfaction: float | None
    distribution: dict[str, int]


AnswerGroup = tuple[str, str | None, int]


def percentage(numerator: int, denominator: int) -> float | None:
    return numerator * 100 / denominator if denominator else None


def summarize(groups: Iterable[AnswerGroup]) -> Counts:
    states: Counter[str] = Counter()
    distribution = dict.fromkeys(OPTIONS, 0)
    for state, option, total in groups:
        states[state] += total
        if state == "valid":
            assert option is not None
            distribution[option] += total

    return Counts(
        valid=states["valid"],
        blank=states["blank"],
        pending=states["pending"],
        invalid=states["invalid"],
        excluded=states["excluded"],
        pending_percent=percentage(states["pending"], sum(states.values())),
        satisfaction=percentage(
            distribution["muito_satisfeito"] + distribution["satisfeito"], states["valid"]
        ),
        distribution=distribution,
    )
