"""Executa o leitor SAT-03 em processo Linux com acesso limitado ao PDF e às bibliotecas."""

import ctypes
import errno
import importlib.util
import json
import os
import subprocess
import sys
import sysconfig
import tempfile
from contextlib import closing
from pathlib import Path

TIMEOUT_SECONDS = 20
MEMORY_BYTES = 768 * 1024 * 1024
OUTPUT_BYTES = 16 * 1024 * 1024
PDF_BYTES = 64 * 1024 * 1024
MAX_PAGES = 1000
PDF_TRAILER_BYTES = 4096
ENGINE = "omr-2.5.0-hibrido-rc.2"
# Uma versão por modelo; o banco exige a mesma em satisfaction_work.complete.
ENGINES = {"modelo_01": ENGINE, "modelo_02": "omr-m02-1.0"}
MODULE = Path(__file__).resolve()


class IsolatedPdfError(Exception):
    """Falha de confinamento, execução ou transporte da leitura."""


def read_isolated(
    source: Path, page: int, *, png_evidence: bool = False, model: str = "modelo_01"
) -> dict:
    """Lê a contagem (página zero) ou o resultado bruto de uma página, sem promovê-lo."""
    source = source.resolve(strict=True)
    if type(page) is not int or not 0 <= page <= MAX_PAGES:
        raise ValueError("Número de página inválido.")
    if model not in ENGINES:
        raise ValueError("Modelo de formulário desconhecido.")
    if not source.is_file() or not 0 < source.stat().st_size <= PDF_BYTES:
        raise ValueError("Entrada PDF fora dos limites.")
    with tempfile.TemporaryFile() as output:
        try:
            result = subprocess.run(
                [
                    sys.executable,
                    "-I",
                    "-S",
                    "-B",
                    str(MODULE),
                    str(source),
                    str(page),
                    "png" if png_evidence else "legacy",
                    model,
                ],
                stdin=subprocess.DEVNULL,
                stdout=output,
                stderr=subprocess.DEVNULL,
                cwd=MODULE.parent,
                env={"OPENBLAS_NUM_THREADS": "1", "GAUCHA_OMR_ENGINE": ENGINE},
                close_fds=True,
                start_new_session=True,
                timeout=TIMEOUT_SECONDS,
                check=False,
            )
        except OSError, subprocess.TimeoutExpired:
            raise IsolatedPdfError("Não foi possível concluir o subprocesso OMR.") from None
        if result.returncode or not 0 < output.tell() <= OUTPUT_BYTES:
            raise IsolatedPdfError("O subprocesso OMR encerrou sem resposta utilizável.")
        output.seek(0)
        return decode_result(output.read(OUTPUT_BYTES + 1))


def reject_json_constant(_: str) -> None:
    raise ValueError


def decode_result(body: bytes) -> dict:
    if len(body) > OUTPUT_BYTES:
        raise IsolatedPdfError("A resposta do subprocesso OMR excedeu o limite.")
    try:
        result = json.loads(body, parse_constant=reject_json_constant)
    except ValueError, RecursionError:
        raise IsolatedPdfError("Resposta inválida do subprocesso OMR.") from None
    if not isinstance(result, dict):
        raise IsolatedPdfError("Resposta inválida do subprocesso OMR.")
    return result


# Linux x86-64 e AArch64 usam os mesmos números de syscall do Landlock.
CREATE_RULESET, ADD_RULE, RESTRICT_SELF = 444, 445, 446
PR_SET_NO_NEW_PRIVS = 38
READ_FILE, READ_DIR = 1 << 2, 1 << 3
PATH_BENEATH = 1
# ABI 3 inclui REFER e TRUNCATE. Todas as escritas tratadas ficam proibidas.
FS_ACCESS_V3 = (1 << 15) - 1


class LandlockPath(ctypes.Structure):
    _layout_ = "ms"
    _pack_ = 1
    _fields_ = [("allowed_access", ctypes.c_uint64), ("parent_fd", ctypes.c_int32)]


def checked_syscall(result: int) -> int:
    if result < 0:
        raise OSError(ctypes.get_errno(), "Landlock indisponível.")
    return result


def restrict_files(libc: ctypes.CDLL, source: Path, libraries: list[Path]) -> None:
    abi = checked_syscall(libc.syscall(CREATE_RULESET, None, 0, 1))
    if abi < 3:
        raise OSError("Landlock ABI 3 ou superior é necessário.")
    mask = ctypes.c_uint64(FS_ACCESS_V3)
    rules = checked_syscall(
        libc.syscall(CREATE_RULESET, ctypes.byref(mask), ctypes.sizeof(mask), 0)
    )
    try:
        for path, access in [(source, READ_FILE), *((p, READ_FILE | READ_DIR) for p in libraries)]:
            fd = os.open(path, os.O_PATH | os.O_CLOEXEC)
            try:
                rule = LandlockPath(access, fd)
                checked_syscall(libc.syscall(ADD_RULE, rules, PATH_BENEATH, ctypes.byref(rule), 0))
            finally:
                os.close(fd)
        checked_syscall(libc.syscall(RESTRICT_SELF, rules, 0))
    finally:
        os.close(rules)


# Lista de chamadas usadas pelo interpretador e pelas bibliotecas nativas.
# Por padrão, ficam vedadas chamadas de rede, de criação de processos e de inspeção de pares.
ALLOWED_SYSCALLS = """
    access arch_prctl brk clock_getres clock_gettime clock_nanosleep close exit exit_group
    faccessat faccessat2 fcntl fstat fstatfs futex getcwd getdents64 getegid geteuid getgid
    getpid getrandom getrlimit gettid getuid lseek madvise mmap mprotect mremap munmap
    newfstatat openat pread64 read readlink readlinkat readv restart_syscall rseq
    rt_sigaction rt_sigprocmask rt_sigreturn sched_getaffinity sched_yield set_robust_list
    set_tid_address statx sysinfo times uname write writev
""".split()


def restrict_syscalls() -> None:
    library = ctypes.CDLL("libseccomp.so.2")
    library.seccomp_init.argtypes = [ctypes.c_uint32]
    library.seccomp_init.restype = ctypes.c_void_p
    library.seccomp_syscall_resolve_name.argtypes = [ctypes.c_char_p]
    library.seccomp_rule_add.argtypes = [
        ctypes.c_void_p,
        ctypes.c_uint32,
        ctypes.c_int,
        ctypes.c_uint,
    ]
    library.seccomp_load.argtypes = [ctypes.c_void_p]
    library.seccomp_release.argtypes = [ctypes.c_void_p]
    library.seccomp_release.restype = None
    allow = 0x7FFF0000
    deny = 0x00050000 | errno.EPERM
    context = library.seccomp_init(deny)
    if not context:
        raise OSError("Não foi possível iniciar o seccomp.")
    try:
        for syscall in ALLOWED_SYSCALLS:
            number = library.seccomp_syscall_resolve_name(syscall.encode("ascii"))
            # Algumas chamadas, como arch_prctl, só existem em uma arquitetura.
            if number >= 0 and library.seccomp_rule_add(context, allow, number, 0) != 0:
                raise OSError("Não foi possível preparar o filtro seccomp.")
        if library.seccomp_load(context) != 0:
            raise OSError("Não foi possível aplicar o filtro seccomp.")
    finally:
        library.seccomp_release(context)


def confine(source: Path) -> None:
    if (
        sys.platform != "linux"
        or os.geteuid() == 0
        or os.uname().machine not in {"x86_64", "aarch64"}
    ):
        raise OSError("O confinamento OMR requer execução Linux sem root.")
    import resource

    paths = sysconfig.get_paths()
    libraries = [
        MODULE.parent,
        *(Path(paths[name]).resolve() for name in ("stdlib", "platstdlib", "purelib", "platlib")),
        (Path("/usr/lib") / sysconfig.get_config_var("MULTIARCH")).resolve(),
    ]
    for limit, ceiling in (
        (resource.RLIMIT_AS, MEMORY_BYTES),
        (resource.RLIMIT_CPU, TIMEOUT_SECONDS - 1),
        (resource.RLIMIT_FSIZE, OUTPUT_BYTES),
        (resource.RLIMIT_NPROC, 1),
        (resource.RLIMIT_CORE, 0),
    ):
        _, hard = resource.getrlimit(limit)
        cap = min(ceiling, hard) if hard != resource.RLIM_INFINITY else ceiling
        resource.setrlimit(limit, (cap, cap))
    libc = ctypes.CDLL(None, use_errno=True)
    checked_syscall(libc.prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0))
    # Em -I -S, nenhuma configuração de usuário ou arquivo .pth é executado.
    sys.path.extend([paths["purelib"], paths["platlib"]])
    restrict_files(libc, source, [path for path in dict.fromkeys(libraries) if path.is_dir()])
    restrict_syscalls()


def load_domain() -> None:
    # Importa pelo diretório permitido sem liberar a listagem da pasta da aplicação.
    package = importlib.util.spec_from_file_location(
        "satisfaction_domain", MODULE.with_name("__init__.py")
    )
    if package is None or package.loader is None:
        raise RuntimeError("Pacote OMR indisponível.")
    domain = importlib.util.module_from_spec(package)
    sys.modules[package.name] = domain
    package.loader.exec_module(domain)


def inspect_document(source: Path) -> dict:
    from satisfaction_domain.pdf_process import open_document, page_dimensions

    document = open_document(source)
    if isinstance(document, dict):
        return document
    with document:
        pages = len(document)
        if not 1 <= pages <= MAX_PAGES:
            return {"error": "Quantidade de páginas fora dos limites.", "reason_code": "page_count"}
        for index in range(pages):
            with closing(document[index]) as page:
                try:
                    page_dimensions(page)
                except ValueError:
                    return {
                        "error": "Dimensões de página fora dos limites.",
                        "reason_code": "render",
                    }
        return {"pages": pages}


def read_child(source: Path, page: int, model: str = "modelo_01") -> dict:
    from satisfaction_domain.pdf_process import run

    # PDFium pode reparar parte de um PDF incompleto. Exigir o fim do arquivo
    # reduz a aceitação de uploads truncados antes da primeira leitura.
    with source.open("rb") as stream:
        size = stream.seek(0, os.SEEK_END)
        stream.seek(max(0, size - PDF_TRAILER_BYTES))
        if (
            not stream.read(PDF_TRAILER_BYTES)
            .rstrip(b"\x00\x09\x0a\x0c\x0d\x20")
            .endswith(b"%%EOF")
        ):
            return {"error": "Fim de arquivo PDF ausente.", "reason_code": "truncated"}
    return run(source, page, model=model) if page else inspect_document(source)


def encode_png_evidence(result: dict) -> dict:
    import base64

    import cv2
    import numpy

    def convert(encoded):
        if not encoded:
            return None
        raster = cv2.imdecode(
            numpy.frombuffer(base64.b64decode(encoded, validate=True), dtype=numpy.uint8),
            cv2.IMREAD_COLOR,
        )
        if raster is None or raster.shape[0] * raster.shape[1] > 4_000_000:
            raise ValueError("Evidência OMR inválida.")
        success, png = cv2.imencode(".png", raster)
        if not success or png.nbytes > 16 * 1024 * 1024:
            raise ValueError("Evidência OMR acima do limite.")
        return base64.b64encode(png.tobytes()).decode("ascii")

    for row in result.get("rows", []):
        row["crop"] = convert(row.get("crop"))
    if "comment_crop" in result:
        result["comment_crop"] = convert(result["comment_crop"])
    return result


if __name__ == "__main__":
    input_pdf = Path(sys.argv[1])
    confine(input_pdf)
    load_domain()
    model = sys.argv[4] if len(sys.argv) > 4 else "modelo_01"
    result = read_child(input_pdf, int(sys.argv[2]), model)
    if sys.argv[3] == "png" and "rows" in result:
        result = encode_png_evidence(result)
    print(json.dumps(result, allow_nan=False, ensure_ascii=True))
