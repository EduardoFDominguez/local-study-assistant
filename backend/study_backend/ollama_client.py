"""Client for the local Ollama HTTP API (adapted from the local-ai-assistant project).

Refuses any non-loopback endpoint and filters out Ollama cloud models. There is no remote
fallback: if Ollama is unreachable, the request fails with an error.
"""
from __future__ import annotations

import json
import os
import shutil
import threading
import urllib.error
import urllib.request
from pathlib import Path
from typing import Iterator

from .config import is_loopback_url


class OllamaError(RuntimeError):
    pass


class OllamaUnavailable(OllamaError):
    pass


class Cancelled(Exception):
    pass


def find_ollama_executable() -> str | None:
    found = shutil.which("ollama")
    if found:
        return found
    local = os.environ.get("LOCALAPPDATA")
    if local:
        candidate = Path(local) / "Programs" / "Ollama" / "ollama.exe"
        if candidate.exists():
            return str(candidate)
    return None


def is_cloud_model(entry: dict) -> bool:
    name = entry.get("name", "")
    return bool(entry.get("remote_host") or entry.get("remote_model")) or name.endswith((":cloud", "-cloud"))


class OllamaClient:
    def __init__(self, endpoint: str, timeout_s: float = 300):
        if not is_loopback_url(endpoint):
            raise ValueError(f"Refusing non-local Ollama endpoint: {endpoint}")
        self.endpoint = endpoint.rstrip("/")
        self.timeout_s = timeout_s
        self._lock = threading.Lock()
        self._active_response = None

    def _request(self, method: str, path: str, body: dict | None = None, timeout: float | None = None):
        data = json.dumps(body).encode("utf-8") if body is not None else None
        req = urllib.request.Request(self.endpoint + path, data=data, method=method,
                                     headers={"Content-Type": "application/json"})
        try:
            return urllib.request.urlopen(req, timeout=timeout or self.timeout_s)
        except urllib.error.HTTPError as e:
            try:
                msg = json.loads(e.read().decode("utf-8", "replace")).get("error", "")
            except Exception:
                msg = ""
            finally:
                e.close()
            raise OllamaError(msg or f"Ollama returned HTTP {e.code}: {e.reason}") from e
        except (urllib.error.URLError, ConnectionError, TimeoutError, OSError) as e:
            raise OllamaUnavailable(f"Cannot reach Ollama at {self.endpoint}: {getattr(e, 'reason', e)}") from e

    def _json(self, method: str, path: str, body: dict | None = None, timeout: float = 5) -> dict:
        with self._request(method, path, body, timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))

    def _stream(self, path: str, body: dict, cancel: threading.Event) -> Iterator[dict]:
        resp = self._request("POST", path, body)
        with self._lock:
            self._active_response = resp
        try:
            for raw in resp:
                if cancel.is_set():
                    raise Cancelled()
                line = raw.strip()
                if not line:
                    continue
                obj = json.loads(line)
                if "error" in obj:
                    raise OllamaError(str(obj["error"]))
                yield obj
        except (OSError, ValueError, AttributeError) as e:
            if cancel.is_set():
                raise Cancelled() from e
            if isinstance(e, TimeoutError):
                raise OllamaUnavailable(f"Ollama sent nothing for {self.timeout_s:g} seconds (timeout)") from e
            raise OllamaUnavailable(f"Connection to Ollama was interrupted: {e}") from e
        finally:
            with self._lock:
                self._active_response = None
            try:
                resp.close()
            except Exception:
                pass
        if cancel.is_set():
            raise Cancelled()

    def abort_stream(self) -> None:
        """Close the in-flight HTTP stream so a blocked read returns promptly."""
        with self._lock:
            resp = self._active_response
        if resp is not None:
            try:
                resp.close()
            except Exception:
                pass

    def version(self) -> str:
        return self._json("GET", "/api/version").get("version", "")

    def local_models(self) -> list[dict]:
        return [m for m in self._json("GET", "/api/tags").get("models", []) if not is_cloud_model(m)]

    def capabilities(self, model: str) -> list[str]:
        return list(self._json("POST", "/api/show", {"model": model}, timeout=10).get("capabilities") or [])

    def loaded(self) -> list[dict]:
        return self._json("GET", "/api/ps").get("models", [])

    def chat_stream(self, model: str, messages: list[dict], *, num_ctx: int, think: bool,
                    cancel: threading.Event, keep_alive: str = "10m") -> Iterator[dict]:
        body = {"model": model, "messages": messages, "stream": True, "think": think,
                "keep_alive": keep_alive, "options": {"num_ctx": num_ctx}}
        return self._stream("/api/chat", body, cancel)
