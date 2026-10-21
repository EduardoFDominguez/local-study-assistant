"""Backup, restore and Markdown export.

Target paths come only from a native file dialog shown by the Tauri shell (the frontend can't
pass a path). Writing goes to a temporary file first, then replaces the target in one step.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import sqlite3
import tempfile
import time
import zipfile
from pathlib import Path

from . import store as store_mod

APP_ID = "local-study-assistant"
LIBRARY_ENTRY = re.compile(r"library/[0-9a-f]{64}\.(pdf|png|jpg|jpeg)")
MAX_RESTORE_BYTES = 20 * 2**30


def _target(path: str, suffix: str) -> Path:
    p = Path(path)
    if not p.is_absolute() or p.suffix.lower() != suffix or not p.parent.is_dir():
        raise ValueError(f"Choose a {suffix} file in an existing folder.")
    return p


def _atomic_write(dest: Path, write) -> None:
    fd, tmp = tempfile.mkstemp(dir=dest.parent, prefix=".lsa-", suffix=".tmp")
    os.close(fd)
    try:
        write(Path(tmp))
        os.replace(tmp, dest)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


def note_markdown(n: dict) -> str:
    meta = [f"- {label}: {n[key]}" for label, key in (("Subject", "subject"), ("Course", "course"), ("Tags", "tags")) if n.get(key)]
    if n.get("doc_title"):
        meta.append(f"- Source: {n['doc_title']}" + (f", page {n['page_no']}" if n.get("page_no") else ""))
    meta.append(f"- Updated: {n['updated_at']}")
    return f"# {n['title']}\n\n" + "\n".join(meta) + "\n\n" + n["body"].rstrip() + "\n"


def export_notes(notes: list[dict], path: str) -> dict:
    if not notes:
        raise ValueError("There are no notes to export.")
    dest = _target(path, ".md")
    text = "\n---\n\n".join(note_markdown(n) for n in notes)
    _atomic_write(dest, lambda p: p.write_text(text, encoding="utf-8"))
    return {"path": str(dest), "count": len(notes)}


def create_backup(data_dir: Path, path: str | Path) -> dict:
    dest = path if isinstance(path, Path) else _target(path, ".zip")
    db = data_dir / "study.db"

    def write(tmp: Path) -> None:
        with tempfile.TemporaryDirectory() as td:
            copy = Path(td) / "study.db"
            src = sqlite3.connect(db)
            dst = sqlite3.connect(copy)
            try:
                src.backup(dst)  # consistent copy even if the app is writing
            finally:
                dst.close()
                src.close()
            with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as z:
                version = sqlite3.connect(copy)
                try:
                    schema = version.execute("PRAGMA user_version").fetchone()[0]
                finally:
                    version.close()
                z.writestr("manifest.json", json.dumps({"app": APP_ID, "schema_version": schema,
                                                         "created": time.strftime("%Y-%m-%d %H:%M:%S")}))
                z.write(copy, "study.db")
                lib = data_dir / "library"
                if lib.is_dir():
                    for f in sorted(lib.iterdir()):
                        if LIBRARY_ENTRY.fullmatch(f"library/{f.name}"):
                            z.write(f, f"library/{f.name}", compress_type=zipfile.ZIP_STORED)

    _atomic_write(dest, write)
    return {"path": str(dest)}


def check_backup(z: zipfile.ZipFile) -> None:
    names = z.namelist()
    if "study.db" not in names or "manifest.json" not in names:
        raise ValueError("This is not a Local Study Assistant backup.")
    for info in z.infolist():
        if info.filename not in ("study.db", "manifest.json") and not LIBRARY_ENTRY.fullmatch(info.filename):
            raise ValueError(f"The backup contains an unexpected file ({info.filename[:80]}). Nothing was restored.")
    if sum(i.file_size for i in z.infolist()) > MAX_RESTORE_BYTES:
        raise ValueError("The backup is too large to restore.")
    try:
        manifest = json.loads(z.read("manifest.json"))
    except ValueError as e:
        raise ValueError("The backup's manifest is damaged.") from e
    if manifest.get("app") != APP_ID:
        raise ValueError("This is not a Local Study Assistant backup.")


def restore_backup(data_dir: Path, path: str) -> dict:
    """Replace all study data with a backup. The current data is backed up first."""
    src = Path(path)
    if not src.is_absolute() or not src.is_file() or src.suffix.lower() != ".zip":
        raise ValueError("Choose a backup .zip file.")
    try:
        z = zipfile.ZipFile(src)
    except zipfile.BadZipFile as e:
        raise ValueError("The backup file is damaged or not a zip file.") from e
    staging = data_dir / "restore-staging"
    shutil.rmtree(staging, ignore_errors=True)
    with z:
        check_backup(z)
        (staging / "library").mkdir(parents=True)
        for info in z.infolist():  # names were validated above, so they stay inside staging
            if info.filename != "manifest.json":
                with z.open(info) as fin, (staging / info.filename).open("wb") as fout:
                    shutil.copyfileobj(fin, fout)
    c = sqlite3.connect(staging / "study.db")
    try:
        ok = c.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        schema = c.execute("PRAGMA user_version").fetchone()[0]
    except sqlite3.DatabaseError:
        ok, schema = False, 0
    finally:
        c.close()
    if not ok:
        shutil.rmtree(staging, ignore_errors=True)
        raise ValueError("The database in the backup is damaged. Nothing was restored.")
    if schema > len(store_mod.MIGRATIONS):
        shutil.rmtree(staging, ignore_errors=True)
        raise ValueError("The backup was made by a newer version of the app. Nothing was restored.")

    safety_dir = data_dir / "backups"
    safety_dir.mkdir(exist_ok=True)
    safety = safety_dir / f"before-restore-{time.strftime('%Y%m%d-%H%M%S')}.zip"
    if (data_dir / "study.db").exists():
        create_backup(data_dir, safety)

    os.replace(staging / "study.db", data_dir / "study.db")
    old = data_dir / "library-old"
    shutil.rmtree(old, ignore_errors=True)
    if (data_dir / "library").exists():
        os.replace(data_dir / "library", old)
    os.replace(staging / "library", data_dir / "library")
    shutil.rmtree(old, ignore_errors=True)
    shutil.rmtree(staging, ignore_errors=True)
    store_mod.Store(data_dir / "study.db")  # upgrade an older backup's schema now
    return {"restored_from": str(src), "safety_backup": str(safety)}
