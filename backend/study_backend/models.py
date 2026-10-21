"""Model manager: lists installed local models and picks one from the configured preferences."""
from __future__ import annotations

from .ollama_client import OllamaClient, OllamaError, find_ollama_executable

_caps_cache: dict[str, list[str]] = {}  # digest -> capabilities


def list_models(client: OllamaClient) -> list[dict]:
    out = []
    for m in client.local_models():
        key = m.get("digest") or m["name"]
        if key not in _caps_cache:
            try:
                _caps_cache[key] = client.capabilities(m["name"])
            except OllamaError:
                _caps_cache[key] = []
        caps = _caps_cache[key]
        out.append({"name": m["name"], "size_gb": round((m.get("size") or 0) / 2**30, 1),
                    "capabilities": caps, "vision": "vision" in caps})
    return [m for m in out if "completion" in m["capabilities"]]


def choose_model(cfg: dict, models: list[dict], ram_total_gb: float) -> tuple[str | None, str]:
    """(model name or None, reason shown to the user)."""
    names = [m["name"] for m in models]
    wanted = cfg.get("model") or ""
    if wanted:
        if wanted in names:
            return wanted, "selected in settings"
        return None, f"The selected model {wanted} is not installed. Choose another model in Settings."
    for pref in cfg["model_preferences"]:
        if ram_total_gb and ram_total_gb < pref["min_ram_gb"]:
            continue
        match = next((n for n in names if n == pref["name"] or n.startswith(pref["name"] + "-")), None)
        if match:
            return match, f"auto: preferred model for {ram_total_gb:g} GB RAM"
    if names:
        return names[0], "auto: no preferred model installed, using the first installed model"
    return None, "No local model is installed. Run: ollama pull qwen3.5:4b"


def ollama_status(client: OllamaClient) -> dict:
    try:
        return {"state": "running", "version": client.version()}
    except OllamaError:
        if find_ollama_executable() is None:
            return {"state": "not_installed", "detail": "Install Ollama from https://ollama.com/download"}
        return {"state": "not_running", "detail": "Start Ollama from the Start menu, then press Retry."}


def gpu_share(client: OllamaClient, model: str) -> float | None:
    """Fraction of the loaded model held in GPU memory, or None if the model is not loaded."""
    try:
        for m in client.loaded():
            if m.get("name") == model or m.get("model") == model:
                size = m.get("size") or 0
                return round((m.get("size_vram") or 0) / size, 2) if size else 0.0
    except OllamaError:
        pass
    return None
