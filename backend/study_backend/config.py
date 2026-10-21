"""Per-machine settings in <data dir>/config.json. Unknown keys and bad values are ignored."""
from __future__ import annotations

import ipaddress
import json
import os
import re
from pathlib import Path
from urllib.parse import urlparse

# Preferred models, best first. A model is picked only if it is installed and the machine has
# at least min_ram_gb of RAM. Names match by prefix, so "qwen3.5:4b" matches "qwen3.5:4b-q4_K_M".
DEFAULT_PREFERENCES = [
    {"name": "qwen3.5:9b", "min_ram_gb": 24},
    {"name": "qwen3.5:4b", "min_ram_gb": 8},
    {"name": "qwen3.5:2b", "min_ram_gb": 4},
]

DEFAULTS: dict = {
    "ollama_url": "http://127.0.0.1:11434",
    "model": "",  # empty: choose automatically from model_preferences
    "think": False,
    "hotkey": "Ctrl+Shift+Space",
    "capture_hotkey": "Ctrl+Alt+Q",
    "timeout_s": 300,
    "num_ctx": 8192,
    "model_preferences": DEFAULT_PREFERENCES,
}

HOTKEY_RE = re.compile(r"^((Ctrl|Control|Alt|Shift|Super|CommandOrControl)\+){1,3}[A-Za-z0-9]{1,6}$")

# Settings the frontend may change, each with its validator.
EDITABLE = {
    "model": lambda v: isinstance(v, str) and len(v) <= 200,
    "think": lambda v: isinstance(v, bool),
    "hotkey": lambda v: isinstance(v, str) and bool(HOTKEY_RE.match(v)),
    "capture_hotkey": lambda v: isinstance(v, str) and bool(HOTKEY_RE.match(v)),
    "timeout_s": lambda v: isinstance(v, int) and not isinstance(v, bool) and 10 <= v <= 3600,
    "num_ctx": lambda v: isinstance(v, int) and not isinstance(v, bool) and 2048 <= v <= 131072,
}


def data_dir() -> Path:
    override = os.environ.get("STUDY_ASSISTANT_DATA")
    base = Path(override) if override else Path(os.environ.get("LOCALAPPDATA") or Path.home()) / "LocalStudyAssistant"
    base.mkdir(parents=True, exist_ok=True)
    return base


def is_loopback_url(url: str) -> bool:
    try:
        p = urlparse(url)
        if p.scheme != "http" or not p.hostname:
            return False
        return p.hostname == "localhost" or ipaddress.ip_address(p.hostname).is_loopback
    except ValueError:
        return False


def load() -> dict:
    cfg = json.loads(json.dumps(DEFAULTS))
    path = data_dir() / "config.json"
    try:
        stored = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return cfg
    if not isinstance(stored, dict):
        return cfg
    for key, value in stored.items():
        if key in EDITABLE and EDITABLE[key](value):
            cfg[key] = value
        elif key == "ollama_url" and isinstance(value, str) and is_loopback_url(value):
            cfg[key] = value
        elif key == "model_preferences" and isinstance(value, list) and all(
                isinstance(p, dict) and isinstance(p.get("name"), str) and isinstance(p.get("min_ram_gb"), (int, float))
                for p in value):
            cfg[key] = value
    return cfg


def save(updates: dict) -> dict:
    """Apply validated updates and write atomically. Raises ValueError on a bad key or value."""
    for key, value in updates.items():
        if key not in EDITABLE:
            raise ValueError(f"Setting '{key}' cannot be changed from the app")
        if not EDITABLE[key](value):
            raise ValueError(f"Invalid value for '{key}'")
    path = data_dir() / "config.json"
    try:
        stored = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(stored, dict):
            stored = {}
    except (OSError, ValueError):
        stored = {}
    stored.update(updates)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(stored, indent=2), encoding="utf-8")
    os.replace(tmp, path)
    return load()
