"""CI-04B: tempos do ensaio de identidade na CI. Emite somente rótulos fixos e durações.

`grupo` agrega etapas e não deve ser somado a elas; `etapa` é sequencial, sem sobreposição.
"""

import sys
import time
from contextlib import contextmanager

_groups = []  # [nome, (etapa aberta, início) ou None]


def _emit(kind, name, event):
    # flush: o stdout do Python em pipe é bufferizado e atrasaria o rótulo.
    print(f"[tempo] {kind}={name} {event}", flush=True)


def _finish(kind, name, started, failed):
    status = "falha" if failed else "ok"
    _emit(kind, name, f"fim status={status} dur={time.monotonic() - started:.2f}s")


def end(failed=False):
    """Fecha a etapa aberta do grupo atual, se houver."""
    if _groups and _groups[-1][1]:
        name, started = _groups[-1][1]
        _groups[-1][1] = None
        _finish("etapa", name, started, failed)


def step(label):
    """Fecha a etapa anterior e abre outra. Dentro de um `finally`, a anterior falhou."""
    end(failed=sys.exc_info()[0] is not None)
    name = f"{_groups[-1][0]}.{label}"
    _emit("etapa", name, "inicio")
    _groups[-1][1] = (name, time.monotonic())


@contextmanager
def group(label):
    """Mede um agregado; serve como `with` ou decorador e não intercepta erros."""
    end()
    name = f"{_groups[-1][0]}.{label}" if _groups else label
    _groups.append([name, None])
    started = time.monotonic()
    _emit("grupo", name, "inicio")
    failed = True
    try:
        yield
        failed = False
    finally:
        end(failed)
        _groups.pop()
        _finish("grupo", name, started, failed)
