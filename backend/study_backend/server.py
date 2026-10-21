"""Line-delimited JSON over stdin/stdout. The only way the app talks to the backend.

Request:  {"id": 1, "method": "solve", "params": {...}}
Response: {"id": 1, "result": ...} or {"id": 1, "error": "message"}
Event:    {"event": "solve", "stream_id": "...", "kind": "chunk" | "thinking", "text": "..."}

Only the methods in HANDLERS exist. There is no shell or code-execution method. The methods that
take a file path (INTERNAL_METHODS) are called only by the Tauri shell with a path the user picked
in a native file dialog; the shell refuses them from the frontend.
"""
from __future__ import annotations

import json
import logging
import re
import sys
import threading
from pathlib import Path

from . import config, council, hardware, library, models, solver, transfer
from .ollama_client import Cancelled, OllamaClient, OllamaError
from .store import Store

log = logging.getLogger("backend")
_out_lock = threading.Lock()
_streams: dict[str, tuple[threading.Event, OllamaClient]] = {}
_streams_lock = threading.Lock()
_store: Store | None = None


def send(obj: dict) -> None:
    line = json.dumps(obj, ensure_ascii=True)
    with _out_lock:
        sys.stdout.write(line + "\n")
        sys.stdout.flush()


_store_lock = threading.Lock()


def store() -> Store:
    global _store
    with _store_lock:  # requests run in parallel threads; migrate the database only once
        if _store is None:
            _store = Store(config.data_dir() / "study.db")
        return _store


def client(cfg: dict) -> OllamaClient:
    return OllamaClient(cfg["ollama_url"], timeout_s=cfg["timeout_s"])


def h_health(_params: dict) -> dict:
    cfg = config.load()
    c = client(cfg)
    hw = hardware.detect(config.data_dir())
    status = models.ollama_status(c)
    installed, chosen, reason = [], None, "Ollama is not running."
    if status["state"] == "running":
        installed = models.list_models(c)
        chosen, reason = models.choose_model(cfg, installed, hw["ram_total_gb"])
    return {"ollama": status, "hardware": hw, "models": installed, "model": chosen, "model_reason": reason,
            "gpu_share": models.gpu_share(c, chosen) if chosen else None,
            "settings": {k: cfg[k] for k in config.EDITABLE}}


def h_solve(params: dict) -> dict:
    stream_id = str(params.get("stream_id") or "")
    if not stream_id or len(stream_id) > 64:
        raise ValueError("stream_id is required")
    cfg = config.load()
    model = params.get("model")
    if not isinstance(model, str) or not model:
        raise ValueError("No model is selected. Open Settings and choose one.")
    images = solver.check_images(params.get("images"))
    question, context = params.get("question", ""), params.get("context", "")
    if not isinstance(context, str):
        raise ValueError("Invalid source text")
    sources, retrieval = [], None
    if params.get("doc") is not None:
        doc_context, sources, retrieval = document_context(params["doc"], question if isinstance(question, str) else "")
        context = doc_context + (f"\n\n{context}" if context.strip() else "")
    messages = solver.build_messages(question, context, params.get("history", []), images)
    cancel, c = threading.Event(), client(cfg)
    with _streams_lock:  # register first so Stop works even during the model check
        _streams[stream_id] = (cancel, c)
    try:
        info = next((m for m in models.list_models(c) if m["name"] == model), None)
        if info is None:
            raise ValueError(f"The model {model} is not installed in Ollama.")
        if images and not info["vision"]:
            raise ValueError(f"The model {model} cannot read images. Turn off \"Send the screenshot\" or choose a vision model.")
        if cancel.is_set():
            return {"cancelled": True}
        emit = lambda kind, text: send({"event": "solve", "stream_id": stream_id, "kind": kind, "text": text})
        result = solver.solve(c, model, messages, num_ctx=cfg["num_ctx"], think=cfg["think"], cancel=cancel, emit=emit)
        result["gpu_share"] = models.gpu_share(c, model)
        if sources:
            result.update(check_citations(result["answer"], sources), sources=sources, retrieval=retrieval)
        log.info("solve done: %ss, %s tokens", result["seconds"], result["tokens"])
        return result
    except Cancelled:
        return {"cancelled": True}
    except OllamaError as e:
        raise ValueError(solver.friendly_error(e, model)) from e
    finally:
        with _streams_lock:
            _streams.pop(stream_id, None)


def h_council(params: dict) -> dict:
    """Double-check a finished answer: same question and sources, a second independent solve,
    a SymPy comparison and, if needed, a judge. Streams events with event="council"."""
    stream_id = str(params.get("stream_id") or "")
    if not stream_id or len(stream_id) > 64:
        raise ValueError("stream_id is required")
    first = params.get("first_answer")
    if not isinstance(first, str) or not first.strip():
        raise ValueError("There is no answer to double-check yet.")
    cfg = config.load()
    model = params.get("model")
    if not isinstance(model, str) or not model:
        raise ValueError("No model is selected. Open Settings and choose one.")
    images = solver.check_images(params.get("images"))
    question, context = params.get("question", ""), params.get("context", "")
    if not isinstance(context, str):
        raise ValueError("Invalid source text")
    if params.get("doc") is not None:
        doc_context, _sources, _mode = document_context(params["doc"], question if isinstance(question, str) else "")
        context = doc_context + (f"\n\n{context}" if context.strip() else "")
    messages = solver.build_messages(question, context, [], images)
    cancel, c = threading.Event(), client(cfg)
    with _streams_lock:
        _streams[stream_id] = (cancel, c)
    try:
        info = next((m for m in models.list_models(c) if m["name"] == model), None)
        if info is None:
            raise ValueError(f"The model {model} is not installed in Ollama.")
        if images and not info["vision"]:
            raise ValueError(f"The model {model} cannot read images.")
        emit = lambda stage, text: send({"event": "council", "stream_id": stream_id, "kind": stage, "text": text})
        result = council.run(c, model, messages, first, num_ctx=cfg["num_ctx"], think=cfg["think"], cancel=cancel, emit=emit)
        log.info("council done: %ss, agree=%s, confidence=%s", result["seconds"], result["agree"], result["confidence"])
        return result
    except Cancelled:
        return {"cancelled": True}
    except OllamaError as e:
        raise ValueError(solver.friendly_error(e, model)) from e
    finally:
        with _streams_lock:
            _streams.pop(stream_id, None)


def h_cancel(params: dict) -> dict:
    with _streams_lock:
        entry = _streams.get(str(params.get("stream_id")))
    if entry:
        entry[0].set()
        entry[1].abort_stream()
    return {"cancelled": bool(entry)}


def h_settings(params: dict) -> dict:
    cfg = config.save(params if isinstance(params, dict) else {})
    return {k: cfg[k] for k in config.EDITABLE}


def h_save(params: dict) -> dict:
    fields = [params.get(k, "") for k in ("question", "context", "answer", "model", "source")]
    starred = params.get("starred", False)
    if not all(isinstance(f, str) for f in fields) or not isinstance(starred, bool):
        raise ValueError("Invalid solution")
    return {"id": store().save_solution(*fields, starred=starred)}


def h_star(params: dict) -> dict:
    starred = params.get("starred")
    if not isinstance(starred, bool):
        raise ValueError("Invalid starred")
    return {"updated": store().star_solution(_int(params, "id"), starred)}


def h_clear_history(_params: dict) -> dict:
    return {"deleted": store().clear_history()}


def h_list(params: dict) -> list:
    q = params.get("query", "")
    return store().list_solutions(q if isinstance(q, str) else "", starred_only=params.get("starred_only") is True)


def h_delete(params: dict) -> dict:
    sid = params.get("id")
    if not isinstance(sid, int) or isinstance(sid, bool):
        raise ValueError("Invalid id")
    return {"deleted": store().delete_solution(sid)}


def _int(params: dict, key: str, optional: bool = False) -> int | None:
    v = params.get(key)
    if v is None and optional:
        return None
    if not isinstance(v, int) or isinstance(v, bool):
        raise ValueError(f"Invalid {key}")
    return v


def _str(params: dict, key: str) -> str:
    v = params.get(key, "")
    if not isinstance(v, str):
        raise ValueError(f"Invalid {key}")
    return v


def document_context(doc: dict, question: str) -> tuple[str, list[dict], str]:
    """Numbered passages [S1], [S2]... from one document, with where each came from."""
    if not isinstance(doc, dict):
        raise ValueError("Invalid document")
    d = store().get_document(_int(doc, "id"))
    first, last = _int(doc, "first", True), _int(doc, "last", True)
    if (first is None) != (last is None) or (first is not None and not 1 <= first <= last <= d["page_count"]):
        raise ValueError(f"Choose pages between 1 and {d['page_count']}.")
    rows, mode = store().passages(d["id"], question, first, last)
    if not rows:
        raise ValueError("No text has been extracted from those pages, so there is nothing to answer from.")
    parts, sources = [], []
    for i, r in enumerate(rows, 1):
        parts.append(f"[S{i}] ({d['title']}, page {r['page_no']})\n{r['text']}")
        sources.append({"label": f"S{i}", "doc_id": d["id"], "title": d["title"], "page": r["page_no"]})
    return "\n\n".join(parts), sources, mode


def check_citations(answer: str, sources: list[dict]) -> dict:
    """Which [S#] labels the answer cites, and which of those were never given to the model."""
    valid = {s["label"] for s in sources}
    cited = sorted(set(re.findall(r"\[(S\d+)\]", answer)), key=lambda x: int(x[1:]))
    return {"cited": [c for c in cited if c in valid], "invalid_citations": [c for c in cited if c not in valid]}


def h_doc_import(params: dict) -> dict:
    path = Path(_str(params, "path"))
    try:
        suffix = library.check_file(path)
        sha = library.sha256_of(path)
        existing = store().find_document_by_hash(sha)
        if existing:
            return {"doc": existing, "duplicate": True, "ocr_pages": []}
        texts = library.pdf_page_texts(path) if suffix == ".pdf" else [""]
    except OSError as e:
        raise ValueError(f"{path.name}: the file could not be read ({e.strerror}).") from e
    name = library.store_file(config.data_dir(), path, sha, suffix)
    doc_id = store().add_document(path.stem, library.KINDS[suffix], name, sha, path.stat().st_size, texts)
    log.info("imported document %s: %d pages", doc_id, len(texts))
    return {"doc": store().get_document(doc_id), "duplicate": False, "ocr_pages": store().pages_without_text(doc_id)}


def h_doc_set_text(params: dict) -> dict:
    text = _str(params, "text").strip()
    store().set_page_text(_int(params, "id"), _int(params, "page"), text, "ocr" if text else "none")
    return {"ok": True}


def h_doc_list(_params: dict) -> list:
    return store().list_documents()


def h_doc_page(params: dict) -> dict:
    doc = store().get_document(_int(params, "id"))
    page = store().get_page(doc["id"], _int(params, "page"))
    scale = params.get("scale", 1.6)
    if not isinstance(scale, (int, float)) or isinstance(scale, bool):
        raise ValueError("Invalid scale")
    return {**page, **library.page_image(config.data_dir(), doc, page["page_no"], scale), "doc": doc}


def h_doc_search(params: dict) -> list:
    return store().search_pages(_str(params, "query"), _int(params, "id", True))


def h_doc_delete(params: dict) -> dict:
    doc = store().delete_document(_int(params, "id"))
    if doc:
        library.stored_path(config.data_dir(), doc["file_name"]).unlink(missing_ok=True)
    return {"deleted": bool(doc)}


def h_notes_list(params: dict) -> dict:
    notes = store().list_notes(_str(params, "query"), _str(params, "subject"), _str(params, "course"), _str(params, "tag"))
    return {"notes": notes, "facets": store().note_facets()}


def h_notes_save(params: dict) -> dict:
    note = params.get("note")
    if not isinstance(note, dict):
        raise ValueError("Invalid note")
    return {"id": store().save_note(note)}


def h_notes_delete(params: dict) -> dict:
    return {"deleted": store().delete_note(_int(params, "id"))}


def h_notes_export(params: dict) -> dict:
    ids = params.get("ids")
    if ids is not None and (not isinstance(ids, list) or not all(isinstance(i, int) and not isinstance(i, bool) for i in ids)):
        raise ValueError("Invalid note list")
    return transfer.export_notes(store().list_notes(ids=ids), _str(params, "path"))


def h_solution_update(params: dict) -> dict:
    return {"updated": store().update_solution(_int(params, "id"), _str(params, "question"), _str(params, "answer"))}


def h_search_all(params: dict) -> dict:
    return store().search_all(_str(params, "query"))


def h_backup_create(params: dict) -> dict:
    store()  # make sure the database exists
    return transfer.create_backup(config.data_dir(), _str(params, "path"))


def h_backup_restore(params: dict) -> dict:
    return transfer.restore_backup(config.data_dir(), _str(params, "path"))


INTERNAL_METHODS = {"documents.import", "documents.set_page_text", "notes.export", "backup.create", "backup.restore"}

HANDLERS = {
    "health": h_health,
    "solve": h_solve,
    "cancel": h_cancel,
    "council": h_council,
    "settings.set": h_settings,
    "solutions.save": h_save,
    "solutions.list": h_list,
    "solutions.delete": h_delete,
    "solutions.update": h_solution_update,
    "solutions.star": h_star,
    "solutions.clear_history": h_clear_history,
    "documents.list": h_doc_list,
    "documents.page": h_doc_page,
    "documents.search": h_doc_search,
    "documents.delete": h_doc_delete,
    "notes.list": h_notes_list,
    "notes.save": h_notes_save,
    "notes.delete": h_notes_delete,
    "search.all": h_search_all,
    "documents.import": h_doc_import,
    "documents.set_page_text": h_doc_set_text,
    "notes.export": h_notes_export,
    "backup.create": h_backup_create,
    "backup.restore": h_backup_restore,
}


def handle(req: dict) -> None:
    rid = req.get("id")
    method = req.get("method")
    params = req.get("params") or {}
    try:
        if method not in HANDLERS:
            raise ValueError(f"Unknown method: {method}")
        if not isinstance(params, dict):
            raise ValueError("params must be an object")
        send({"id": rid, "result": HANDLERS[method](params)})
    except ValueError as e:
        send({"id": rid, "error": str(e)})
    except Exception as e:  # never let one request kill the backend
        log.exception("method %s failed", method)
        send({"id": rid, "error": f"Internal error: {type(e).__name__}"})


def main() -> None:
    logging.basicConfig(filename=config.data_dir() / "backend.log", level=logging.INFO,
                        format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    log.info("backend started")
    for line in sys.stdin:
        line = line.strip().lstrip("\ufeff")
        if not line:
            continue
        try:
            req = json.loads(line)
            if not isinstance(req, dict):
                raise ValueError
        except ValueError:
            send({"id": None, "error": "Invalid request"})
            continue
        threading.Thread(target=handle, args=(req,)).start()
    # stdin closed (the app quit): stop generations; Python waits for the other threads to reply.
    with _streams_lock:
        for cancel, c in _streams.values():
            cancel.set()
            c.abort_stream()
