"""Projeção das contagens da RPC SAT-04 com a regra incorporada de satisfação."""

from collections.abc import Iterable, Mapping
from typing import TypedDict

from .catalog import INDICATORS
from .statistics import AnswerGroup, Counts, summarize


class CountRow(TypedDict):
    indicator: str
    state: str
    option: str | None
    total: int


def summarize_dashboard(rows: Iterable[CountRow]) -> tuple[Counts, Mapping[str, Counts]]:
    """Calcula taxas gerais e por indicador sem arredondar ou repetir regras de publicação."""
    by_indicator: dict[str, list[AnswerGroup]] = {code: [] for code, _ in INDICATORS}
    for row in rows:
        by_indicator[row["indicator"]].append((row["state"], row["option"], row["total"]))
    overall = summarize(group for groups in by_indicator.values() for group in groups)
    return overall, {code: summarize(groups) for code, groups in by_indicator.items()}
