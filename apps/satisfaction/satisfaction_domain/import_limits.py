"""Limites operacionais e tetos de proteção do transporte multipart."""

import os

MIB = 1024 * 1024
MAX_FILES = 80
MAX_BATCH_BYTES = 1024 * MIB
REFERENCE_BYTES = 32 * 1024
MULTIPART_OVERHEAD = 1024 * 1024


def setting(name, default, maximum):
    try:
        value = int(os.environ.get(name, default))
    except ValueError:
        value = default
    return min(maximum, max(1, value))


def file_count_limit():
    return setting("GAUCHA_MAX_ARQUIVOS", 40, MAX_FILES)


def file_limit():
    return setting("GAUCHA_MAX_PDF_MB", 64, 128) * MIB


def batch_limit():
    return setting("GAUCHA_MAX_LOTE_MB", 512, MAX_BATCH_BYTES // MIB) * MIB


def page_limit():
    return setting("GAUCHA_MAX_PAGINAS", 1000, 2000)
