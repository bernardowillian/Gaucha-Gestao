"""Localização complementar por extremos e diagnóstico de corte lateral."""

from itertools import pairwise
from statistics import median

import cv2 as cv
import numpy as np

from . import omr


def right_endpoints(ink, columns, rows):
    """Infere uma borda ausente por fins de horizontais observados na imagem."""
    step = (columns[-2] - columns[0]) / 4
    reference = columns[-1]
    radius = round(step * 0.13)
    continuity = min(8, max(4, round(step * 0.043)))
    band = max(2, round(median(np.diff(rows)) * 0.10))
    if reference + radius >= ink.shape[1] or reference - radius <= columns[-2]:
        return []
    ends = []
    for y in rows:
        patch = ink[y - band : y + band + 1, reference - radius : reference + radius + 1]
        votes = np.any(patch != 0, axis=0)
        # O trecho à esquerda deve ter tinta contínua e o exterior deve estar livre.
        edges = np.flatnonzero(votes[:-1] & ~votes[1:])
        for edge in edges:
            if edge >= continuity and edge + continuity < len(votes):
                if (
                    votes[edge - continuity : edge + 1].mean() >= 0.88
                    and not votes[edge + 1 : edge + continuity + 1].any()
                ):
                    ends.append(int(reference - radius + edge))
                    break
    if len(ends) < 7 or np.ptp(ends) > step * 0.085:
        return []
    return ends


def recovered_grid(image, angle, turn, normalized, xs, ys, profile, ends, **evidence):
    h, w = image.shape[:2]
    scale = min(1, profile.long_edge / max(h, w))
    dimensions = (round(w * scale), round(h * scale))
    aligned, _ = omr.deskew_with_padding(image, angle)
    full = np.ascontiguousarray(np.rot90(aligned, turn))
    fx, fy = w / dimensions[0], h / dimensions[1]
    if turn % 2:
        fx, fy = fy, fx

    def restore(coords, small_size, full_size, factor):
        return tuple(
            round((p - (small_size - 1) / 2) * factor + (full_size - 1) / 2) for p in coords
        )

    full_x = restore(xs, normalized.shape[1], full.shape[1], fx)
    full_y = restore(ys, normalized.shape[0], full.shape[0], fy)
    label = round(full_x[0] - (full_x[-1] - full_x[0]) / 5 * sum(profile.label_width) / 2)
    return omr.Grid(
        full,
        omr.adaptive_ink(cv.cvtColor(full, cv.COLOR_BGR2GRAY)),
        full_x,
        full_y,
        max(label, 0),
        None,
        profile,
        omr.geometry_details(
            "borda-por-fins-de-linha",
            angle,
            turn,
            xs,
            ys,
            None,
            right_endpoints=ends,
            inferred=["label_border", "right_border"],
            **evidence,
        ),
    )


def clipped_right(reduced, angle, traces):
    """Exige divisas, rótulos e linhas que chegam à borda física antes da sexta divisa."""
    aligned, matrix = omr.deskew_with_padding(reduced, angle)
    for turn, ink, horizontal, vertical in traces:
        height, width = ink.shape
        peaks = omr.peaks(np.count_nonzero(vertical, axis=0), height * 0.11)
        for index in range(len(peaks) - 4):
            xs = tuple(peaks[index : index + 5])
            step = (xs[-1] - xs[0]) / 4
            if not 0.048 * width <= step <= 0.15 * width:
                continue
            if any(abs((b - a) / step - 1) > 0.14 for a, b in pairwise(xs)):
                continue
            expected = round(xs[-1] + step)
            if expected < width - step * 0.08:
                continue
            columns = (*xs, expected)
            padded = np.pad(horizontal, ((0, 0), (0, max(0, expected - width + 1))))
            for profile in omr.PROFILES:
                for ys, _, _ in omr.incomplete_rows(padded, columns, profile):
                    if omr.label_evidence(ink, columns, ys, profile) < 6:
                        continue
                    if (
                        min(
                            np.any(vertical[ys[0] : ys[-1], x - 4 : x + 5], axis=1).mean()
                            for x in xs
                        )
                        < 0.65
                    ):
                        continue
                    at_edge = 0
                    for y in ys:
                        left, right = xs[-1], expected
                        if omr.cells_inside_source(
                            (left, right),
                            (y, y),
                            turn,
                            aligned.shape[:2],
                            matrix,
                            reduced.shape[:2],
                        ):
                            continue
                        while right - left > 1:
                            middle = (left + right) // 2
                            if omr.cells_inside_source(
                                (xs[-1], middle),
                                (y, y),
                                turn,
                                aligned.shape[:2],
                                matrix,
                                reduced.shape[:2],
                            ):
                                left = middle
                            else:
                                right = middle
                        span = horizontal[max(0, y - 3) : y + 4, max(xs[-1], left - 12) : left - 2]
                        at_edge += span.shape[1] >= 6 and np.any(span, axis=0).mean() >= 0.8
                    if at_edge >= 7:
                        return omr.geometry_details(
                            "corte-lateral-provavel",
                            angle,
                            turn,
                            xs,
                            ys,
                            None,
                            observed_dividers=5,
                            expected_right_divider=expected,
                            lines_at_source_edge=int(at_edge),
                            suspected_missing="last_option",
                        )
    return None


def grids_from_core(ink, horizontal, vertical):
    """Localiza as linhas nas três primeiras opções e verifica todas as cinco."""
    h, w = ink.shape
    peaks = omr.peaks(np.count_nonzero(vertical, axis=0), h * 0.11)
    for index in range(len(peaks) - 4):
        core = tuple(peaks[index : index + 5])
        step = (core[-1] - core[0]) / 4
        if not 0.048 * w <= step <= 0.15 * w:
            continue
        if any(abs((b - a) / step - 1) > 0.14 for a, b in pairwise(core)):
            continue
        expected = (*core, round(core[-1] + step))
        for profile in omr.PROFILES:
            for ys, _, row_support in omr.incomplete_rows(
                horizontal, expected, profile, observed_right=core[-2]
            ):
                support = [
                    float(np.any(vertical[ys[0] : ys[-1], x - 4 : x + 5], axis=1).mean())
                    for x in core
                ]
                if min(support) < 0.87:
                    continue
                ends = right_endpoints(ink, expected, ys)
                if not ends:
                    continue
                xs = (*core, round(median(ends)))
                if abs((xs[-1] - core[-1]) / step - 1) > 0.14:
                    continue
                # Confirma as horizontais nas cinco células, incluindo a opção
                # cuja divisa externa foi localizada pelos finais de linha.
                band = max(2, round(median(np.diff(ys)) * 0.30))
                complete_rows = sum(
                    all(
                        np.any(horizontal[y - band : y + band + 1, left:right], axis=0).mean()
                        >= 0.75
                        for left, right in pairwise(xs)
                    )
                    for y in ys
                    if band <= y < h - band
                )
                if complete_rows < 7:
                    continue
                labels = omr.label_evidence(ink, xs, ys, profile)
                stops = omr.option_end(ink, xs, ys)
                if labels >= 6 and stops >= 2:
                    yield (
                        xs,
                        ys,
                        profile,
                        ends,
                        dict(
                            column_support=[round(value, 3) for value in support],
                            row_support=[round(float(value), 3) for value in row_support],
                            complete_rows=complete_rows,
                            label_rows=labels,
                            confirmed_option_ends=stops,
                        ),
                    )


def locate_by_endpoints(image, trace=None, diagnose_cut=False, recover_core=False):
    """Acrescenta uma alternativa exclusivamente para a borda direita ausente."""
    candidates = []
    traces = []

    def collect(stage, turn, aligned, ink, horizontal, vertical, checks):
        if trace is not None:
            trace(stage, turn, aligned, ink, horizontal, vertical, checks)
        if stage != "grade-com-borda-incompleta":
            return
        if diagnose_cut:
            traces.append((turn, ink, horizontal, vertical))
        for check in checks:
            supports = check.get("column_support", [])
            if check["stage"] != "continuity" or len(supports) != 6 or min(supports[:5]) < 0.87:
                continue
            profile = next(p for p in omr.PROFILES if p.version == check["profile"])
            xs, ys = check["columns"], check["rows"]
            ends = right_endpoints(ink, xs, ys)
            if not ends:
                continue
            xs = (*xs[:-1], round(median(ends)))
            if omr.label_evidence(ink, xs, ys, profile) < 6 or omr.option_end(ink, xs, ys) < 2:
                continue
            candidates.append((turn, ink.shape, xs, ys, profile, ends))

    try:
        return omr.locate_grid(image, trace=collect)
    except omr.GeometryError as error:
        if recover_core and error.code in {"columns", "rows", "continuity"} and not candidates:
            return locate_from_core(image, traces, error)
        if (
            diagnose_cut
            and error.code in {"columns", "rows", "continuity"}
            and not candidates
            and traces
        ):
            profile = omr.PROFILE
            scale = min(1, profile.long_edge / max(image.shape[:2]))
            reduced = cv.resize(image, None, fx=scale, fy=scale, interpolation=cv.INTER_AREA)
            angle = omr.skew_angle(reduced, profile.max_skew)
            evidence = clipped_right(reduced, angle, traces)
            if evidence:
                raise omr.GeometryError(
                    "A última opção parece cortada na digitalização. Confira o original.",
                    "clipped_cells",
                    {**error.evidence, **evidence},
                ) from error
        if error.code != "continuity" or len(candidates) != 1:
            raise
    turn, _, xs, ys, profile, ends = candidates[0]
    scale = min(1, profile.long_edge / max(image.shape[:2]))
    reduced = cv.resize(image, None, fx=scale, fy=scale, interpolation=cv.INTER_AREA)
    angle = omr.skew_angle(reduced, profile.max_skew)
    aligned, matrix = omr.deskew_with_padding(reduced, angle)
    if not omr.cells_inside_source(xs, ys, turn, aligned.shape[:2], matrix, reduced.shape[:2]):
        raise omr.GeometryError("O raster corta parte da grade.", "clipped_cells")
    return recovered_grid(image, angle, turn, np.rot90(aligned, turn), xs, ys, profile, ends)


def locate_with_contrast(image, trace=None):
    """Compara CLAHE com o raster original; pode amplificar ruído de digitalização."""
    lab = cv.cvtColor(image, cv.COLOR_BGR2LAB)
    lab[:, :, 0] = cv.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8)).apply(lab[:, :, 0])
    return omr.locate_grid(cv.cvtColor(lab, cv.COLOR_LAB2BGR), trace=trace)


def locate_from_core(image, traces, error):
    scale = min(1, omr.PROFILE.long_edge / max(image.shape[:2]))
    reduced = cv.resize(image, None, fx=scale, fy=scale, interpolation=cv.INTER_AREA)
    angle = omr.skew_angle(reduced, omr.PROFILE.max_skew)
    aligned, matrix = omr.deskew_with_padding(reduced, angle)
    candidates = []
    for turn, ink, horizontal, vertical in traces:
        for xs, ys, profile, ends, evidence in grids_from_core(ink, horizontal, vertical):
            # A faixa clara depois dos finais precisa pertencer ao raster, e não ao
            # preenchimento branco usado para corrigir a inclinação.
            margin = max(4, round((xs[-2] - xs[0]) / 4 * 0.08))
            observed_extent = (xs[0], max(ends) + margin)
            if omr.cells_inside_source(
                observed_extent, ys, turn, aligned.shape[:2], matrix, reduced.shape[:2]
            ):
                candidates.append((turn, ink, xs, ys, profile, ends, evidence))
    if len(candidates) == 1:
        turn, ink, xs, ys, profile, ends, evidence = candidates[0]
        return recovered_grid(
            image,
            angle,
            turn,
            ink,
            xs,
            ys,
            profile,
            ends,
            core_recovery=True,
            source_size=[image.shape[1], image.shape[0]],
            normalized_size=[ink.shape[1], ink.shape[0]],
            **evidence,
        )
    if candidates:
        raise omr.GeometryError(
            "A posição, a orientação ou o modelo da grade ficou ambíguo.",
            "ambiguous_grid",
            {**error.evidence, "core_candidates": len(candidates)},
        ) from error
    evidence = clipped_right(reduced, angle, traces)
    if evidence:
        raise omr.GeometryError(
            "A última opção parece cortada na digitalização. Confira o original.",
            "clipped_cells",
            {**error.evidence, **evidence},
        ) from error
    raise error
