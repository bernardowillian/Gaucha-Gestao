"""Limite de memória antes de inicializar as bibliotecas nativas."""

import sys

MEMORY_BYTES = 768 * 1024 * 1024


def limit_memory():
    if sys.platform == "win32":
        return limit_windows_job()
    import resource

    _, hard = resource.getrlimit(resource.RLIMIT_AS)
    cap = min(MEMORY_BYTES, hard) if hard != resource.RLIM_INFINITY else MEMORY_BYTES
    resource.setrlimit(resource.RLIMIT_AS, (cap, cap))
    return None


def limit_windows_job():
    import ctypes as c
    from ctypes import wintypes as w

    class BasicLimits(c.Structure):
        _fields_ = [
            ("PerProcessUserTimeLimit", c.c_longlong),
            ("PerJobUserTimeLimit", c.c_longlong),
            ("LimitFlags", w.DWORD),
            ("MinimumWorkingSetSize", c.c_size_t),
            ("MaximumWorkingSetSize", c.c_size_t),
            ("ActiveProcessLimit", w.DWORD),
            ("Affinity", c.c_size_t),
            ("PriorityClass", w.DWORD),
            ("SchedulingClass", w.DWORD),
        ]

    class ExtendedLimits(c.Structure):
        _fields_ = [
            ("BasicLimitInformation", BasicLimits),
            ("IoInfo", c.c_ulonglong * 6),
            ("ProcessMemoryLimit", c.c_size_t),
            ("JobMemoryLimit", c.c_size_t),
            ("PeakProcessMemoryUsed", c.c_size_t),
            ("PeakJobMemoryUsed", c.c_size_t),
        ]

    kernel = c.WinDLL("kernel32", use_last_error=True)
    kernel.CreateJobObjectW.argtypes = [w.LPVOID, w.LPCWSTR]
    kernel.CreateJobObjectW.restype = w.HANDLE
    kernel.SetInformationJobObject.argtypes = [w.HANDLE, c.c_int, w.LPVOID, w.DWORD]
    kernel.AssignProcessToJobObject.argtypes = [w.HANDLE, w.HANDLE]
    kernel.GetCurrentProcess.restype = w.HANDLE
    kernel.CloseHandle.argtypes = [w.HANDLE]
    job = kernel.CreateJobObjectW(None, None)
    if not job:
        raise c.WinError(c.get_last_error())
    limits = ExtendedLimits()
    limits.BasicLimitInformation.LimitFlags = 0x100  # JOB_OBJECT_LIMIT_PROCESS_MEMORY
    limits.ProcessMemoryLimit = MEMORY_BYTES
    if not kernel.SetInformationJobObject(
        job, 9, c.byref(limits), c.sizeof(limits)
    ) or not kernel.AssignProcessToJobObject(job, kernel.GetCurrentProcess()):
        failure = c.WinError(c.get_last_error())
        kernel.CloseHandle(job)
        raise failure
    return job  # O Windows fecha o handle ao encerrar o processo.
