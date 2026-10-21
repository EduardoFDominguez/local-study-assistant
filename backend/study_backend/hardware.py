"""Read-only hardware detection: RAM, CPU, GPU and disk. No subprocesses, no system changes."""
from __future__ import annotations

import ctypes
import os
import shutil
import sys
from pathlib import Path

GPU_CLASS_KEY = r"SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}"


def ram_gb() -> tuple[float, float]:
    """(total, available) in GB."""
    if sys.platform != "win32":
        return 0.0, 0.0

    class MEMORYSTATUSEX(ctypes.Structure):
        _fields_ = [("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong), ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong), ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong), ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong)]

    m = MEMORYSTATUSEX()
    m.dwLength = ctypes.sizeof(m)
    ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m))
    return round(m.ullTotalPhys / 2**30, 1), round(m.ullAvailPhys / 2**30, 1)


def cpu_name() -> str:
    if sys.platform == "win32":
        import winreg
        try:
            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"HARDWARE\DESCRIPTION\System\CentralProcessor\0") as k:
                return str(winreg.QueryValueEx(k, "ProcessorNameString")[0]).strip()
        except OSError:
            pass
    return "unknown"


def gpus() -> list[dict]:
    """Display adapters from the registry, with dedicated memory where the driver reports it."""
    if sys.platform != "win32":
        return []
    import winreg
    found = []
    try:
        root = winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, GPU_CLASS_KEY)
    except OSError:
        return []
    with root:
        for i in range(32):
            try:
                sub = winreg.EnumKey(root, i)
            except OSError:
                break
            if not sub.isdigit():
                continue
            try:
                with winreg.OpenKey(root, sub) as k:
                    name = str(winreg.QueryValueEx(k, "DriverDesc")[0])
                    try:
                        mem = int(winreg.QueryValueEx(k, "HardwareInformation.qwMemorySize")[0])
                    except (OSError, ValueError, TypeError):
                        mem = 0
            except OSError:
                continue
            if name and not any(g["name"] == name for g in found):
                found.append({"name": name, "dedicated_gb": round(mem / 2**30, 1) if mem else None})
    return found


def ollama_models_dir() -> Path:
    return Path(os.environ.get("OLLAMA_MODELS") or Path.home() / ".ollama" / "models")


def free_gb(path: Path) -> float | None:
    p = path
    while not p.exists() and p != p.parent:
        p = p.parent
    try:
        return round(shutil.disk_usage(p).free / 2**30, 1)
    except OSError:
        return None


def detect(data_dir: Path) -> dict:
    total, avail = ram_gb()
    return {
        "cpu": cpu_name(),
        "logical_cpus": os.cpu_count() or 0,
        "ram_total_gb": total,
        "ram_available_gb": avail,
        "gpus": gpus(),
        "free_gb_data": free_gb(data_dir),
        "free_gb_models": free_gb(ollama_models_dir()),
    }
