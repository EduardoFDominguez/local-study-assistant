"""SQLite storage with numbered migrations (tracked in PRAGMA user_version)."""
from __future__ import annotations

import re
import sqlite3
from contextlib import contextmanager
from pathlib import Path

from .library import chunk_text, fts_or, search_terms

MIGRATIONS = [
    # 1: saved solutions with full-text search
    """
    CREATE TABLE solutions (
        id INTEGER PRIMARY KEY,
        question TEXT NOT NULL,
        context TEXT NOT NULL DEFAULT '',
        answer TEXT NOT NULL,
        model TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE VIRTUAL TABLE solutions_fts USING fts5(question, answer, content='solutions', content_rowid='id');
    CREATE TRIGGER solutions_ai AFTER INSERT ON solutions BEGIN
        INSERT INTO solutions_fts(rowid, question, answer) VALUES (new.id, new.question, new.answer);
    END;
    CREATE TRIGGER solutions_ad AFTER DELETE ON solutions BEGIN
        INSERT INTO solutions_fts(solutions_fts, rowid, question, answer) VALUES ('delete', old.id, old.question, old.answer);
    END;
    CREATE TRIGGER solutions_au AFTER UPDATE ON solutions BEGIN
        INSERT INTO solutions_fts(solutions_fts, rowid, question, answer) VALUES ('delete', old.id, old.question, old.answer);
        INSERT INTO solutions_fts(rowid, question, answer) VALUES (new.id, new.question, new.answer);
    END;
    """,
    # 2: where a solution's question came from (window title or screen region)
    "ALTER TABLE solutions ADD COLUMN source TEXT NOT NULL DEFAULT '';",
    # 3: document library (pages and searchable passages) and notes
    """
    CREATE TABLE documents (
        id INTEGER PRIMARY KEY,
        title TEXT NOT NULL,
        kind TEXT NOT NULL,
        file_name TEXT NOT NULL,
        sha256 TEXT NOT NULL UNIQUE,
        size INTEGER NOT NULL,
        page_count INTEGER NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE pages (
        doc_id INTEGER NOT NULL REFERENCES documents(id),
        page_no INTEGER NOT NULL,
        text TEXT NOT NULL DEFAULT '',
        method TEXT NOT NULL DEFAULT 'none',
        PRIMARY KEY (doc_id, page_no)
    );
    CREATE TABLE chunks (
        id INTEGER PRIMARY KEY,
        doc_id INTEGER NOT NULL REFERENCES documents(id),
        page_no INTEGER NOT NULL,
        seq INTEGER NOT NULL,
        text TEXT NOT NULL
    );
    CREATE INDEX chunks_page ON chunks(doc_id, page_no, seq);
    CREATE VIRTUAL TABLE chunks_fts USING fts5(text, content='chunks', content_rowid='id');
    CREATE TRIGGER chunks_ai AFTER INSERT ON chunks BEGIN
        INSERT INTO chunks_fts(rowid, text) VALUES (new.id, new.text);
    END;
    CREATE TRIGGER chunks_ad AFTER DELETE ON chunks BEGIN
        INSERT INTO chunks_fts(chunks_fts, rowid, text) VALUES ('delete', old.id, old.text);
    END;
    CREATE TABLE notes (
        id INTEGER PRIMARY KEY,
        title TEXT NOT NULL,
        body TEXT NOT NULL DEFAULT '',
        subject TEXT NOT NULL DEFAULT '',
        course TEXT NOT NULL DEFAULT '',
        tags TEXT NOT NULL DEFAULT '',
        doc_id INTEGER REFERENCES documents(id),
        page_no INTEGER,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE VIRTUAL TABLE notes_fts USING fts5(title, body, subject, course, tags, content='notes', content_rowid='id');
    CREATE TRIGGER notes_ai AFTER INSERT ON notes BEGIN
        INSERT INTO notes_fts(rowid, title, body, subject, course, tags) VALUES (new.id, new.title, new.body, new.subject, new.course, new.tags);
    END;
    CREATE TRIGGER notes_ad AFTER DELETE ON notes BEGIN
        INSERT INTO notes_fts(notes_fts, rowid, title, body, subject, course, tags) VALUES ('delete', old.id, old.title, old.body, old.subject, old.course, old.tags);
    END;
    CREATE TRIGGER notes_au AFTER UPDATE ON notes BEGIN
        INSERT INTO notes_fts(notes_fts, rowid, title, body, subject, course, tags) VALUES ('delete', old.id, old.title, old.body, old.subject, old.course, old.tags);
        INSERT INTO notes_fts(rowid, title, body, subject, course, tags) VALUES (new.id, new.title, new.body, new.subject, new.course, new.tags);
    END;
    """,
    # 4: history. Every finished answer is kept; starred ones survive "Clear history".
    # Solutions saved by hand before this version were kept on purpose, so they start starred.
    """
    ALTER TABLE solutions ADD COLUMN starred INTEGER NOT NULL DEFAULT 0;
    UPDATE solutions SET starred = 1;
    """,
]

NOTE_FIELDS = ("title", "body", "subject", "course", "tags")
NOTE_LIMITS = {"title": 300, "body": 200_000, "subject": 100, "course": 100, "tags": 500}


def quoted_and(query: str) -> str:
    """User search text as an FTS query of quoted words, so it is never FTS syntax."""
    return " ".join(f'"{w}"' for w in re.findall(r"\w+", query or ""))


class Store:
    def __init__(self, path: Path):
        self.path = path
        with self._db() as c:
            version = c.execute("PRAGMA user_version").fetchone()[0]
            if version > len(MIGRATIONS):
                raise RuntimeError("The database was created by a newer version of the app.")
            for i in range(version, len(MIGRATIONS)):
                try:
                    c.executescript(f"BEGIN IMMEDIATE; {MIGRATIONS[i]} PRAGMA user_version = {i + 1}; COMMIT;")
                except sqlite3.OperationalError:
                    c.rollback()
                    # Another process may have applied this migration first; that is fine.
                    if c.execute("PRAGMA user_version").fetchone()[0] <= i:
                        raise

    @contextmanager
    def _db(self):
        """A connection that commits on success, rolls back on error, and is always closed."""
        c = sqlite3.connect(self.path, timeout=10)
        c.row_factory = sqlite3.Row
        try:
            with c:
                yield c
        finally:
            c.close()

    # ---- solutions -------------------------------------------------------
    def save_solution(self, question: str, context: str, answer: str, model: str, source: str = "",
                      starred: bool = False) -> int:
        if not question.strip() or not answer.strip():
            raise ValueError("Nothing to save yet.")
        with self._db() as c:
            return c.execute("INSERT INTO solutions(question, context, answer, model, source, starred) VALUES (?,?,?,?,?,?)",
                             (question, context, answer, model, source[:500], int(starred))).lastrowid

    def star_solution(self, solution_id: int, starred: bool) -> bool:
        with self._db() as c:
            return c.execute("UPDATE solutions SET starred = ? WHERE id = ?", (int(starred), int(solution_id))).rowcount == 1

    def clear_history(self) -> int:
        """Delete every solution that is not starred. Returns how many were deleted."""
        with self._db() as c:
            return c.execute("DELETE FROM solutions WHERE starred = 0").rowcount

    def update_solution(self, solution_id: int, question: str, answer: str) -> bool:
        if not question.strip() or not answer.strip():
            raise ValueError("The question and answer can't be empty.")
        with self._db() as c:
            return c.execute("UPDATE solutions SET question = ?, answer = ? WHERE id = ?",
                             (question, answer, int(solution_id))).rowcount == 1

    def list_solutions(self, query: str = "", limit: int = 100, starred_only: bool = False) -> list[dict]:
        star = " AND s.starred = 1" if starred_only else ""
        with self._db() as c:
            fts = quoted_and(query)
            if fts:
                rows = c.execute("SELECT s.* FROM solutions_fts f JOIN solutions s ON s.id = f.rowid "
                                 f"WHERE solutions_fts MATCH ?{star} ORDER BY rank LIMIT ?", (fts, limit))
            else:
                rows = c.execute(f"SELECT s.* FROM solutions s WHERE 1{star} ORDER BY s.id DESC LIMIT ?", (limit,))
            return [dict(r) for r in rows]

    def delete_solution(self, solution_id: int) -> bool:
        with self._db() as c:
            return c.execute("DELETE FROM solutions WHERE id = ?", (int(solution_id),)).rowcount == 1

    # ---- documents -------------------------------------------------------
    def find_document_by_hash(self, sha: str) -> dict | None:
        with self._db() as c:
            r = c.execute("SELECT * FROM documents WHERE sha256 = ?", (sha,)).fetchone()
            return dict(r) if r else None

    def add_document(self, title: str, kind: str, file_name: str, sha: str, size: int, texts: list[str]) -> int:
        with self._db() as c:
            doc_id = c.execute("INSERT INTO documents(title, kind, file_name, sha256, size, page_count) VALUES (?,?,?,?,?,?)",
                               (title[:300], kind, file_name, sha, size, len(texts))).lastrowid
            for n, text in enumerate(texts, 1):
                self._write_page(c, doc_id, n, text, "text" if text else "none")
            return doc_id

    @staticmethod
    def _write_page(c, doc_id: int, page_no: int, text: str, method: str) -> None:
        c.execute("INSERT OR REPLACE INTO pages(doc_id, page_no, text, method) VALUES (?,?,?,?)", (doc_id, page_no, text, method))
        c.execute("DELETE FROM chunks WHERE doc_id = ? AND page_no = ?", (doc_id, page_no))
        for seq, part in enumerate(chunk_text(text)):
            c.execute("INSERT INTO chunks(doc_id, page_no, seq, text) VALUES (?,?,?,?)", (doc_id, page_no, seq, part))

    def set_page_text(self, doc_id: int, page_no: int, text: str, method: str) -> None:
        with self._db() as c:
            if not c.execute("SELECT 1 FROM pages WHERE doc_id = ? AND page_no = ?", (doc_id, page_no)).fetchone():
                raise ValueError("No such page.")
            self._write_page(c, doc_id, page_no, text, method)

    def list_documents(self) -> list[dict]:
        with self._db() as c:
            rows = c.execute("""SELECT d.*,
                    (SELECT COUNT(*) FROM pages p WHERE p.doc_id = d.id AND p.method = 'ocr') AS ocr_pages,
                    (SELECT COUNT(*) FROM pages p WHERE p.doc_id = d.id AND p.method = 'none') AS empty_pages
                FROM documents d ORDER BY d.id DESC""")
            return [dict(r) for r in rows]

    def get_document(self, doc_id: int) -> dict:
        with self._db() as c:
            r = c.execute("SELECT * FROM documents WHERE id = ?", (int(doc_id),)).fetchone()
            if not r:
                raise ValueError("That document is no longer in the library.")
            return dict(r)

    def get_page(self, doc_id: int, page_no: int) -> dict:
        with self._db() as c:
            r = c.execute("SELECT page_no, text, method FROM pages WHERE doc_id = ? AND page_no = ?",
                          (int(doc_id), int(page_no))).fetchone()
            if not r:
                raise ValueError("No such page.")
            return dict(r)

    def pages_without_text(self, doc_id: int) -> list[int]:
        with self._db() as c:
            return [r[0] for r in c.execute("SELECT page_no FROM pages WHERE doc_id = ? AND length(trim(text)) < 20 "
                                            "ORDER BY page_no", (doc_id,))]

    def delete_document(self, doc_id: int) -> dict | None:
        with self._db() as c:
            r = c.execute("SELECT * FROM documents WHERE id = ?", (int(doc_id),)).fetchone()
            if not r:
                return None
            c.execute("UPDATE notes SET doc_id = NULL, page_no = NULL WHERE doc_id = ?", (doc_id,))
            c.execute("DELETE FROM chunks WHERE doc_id = ?", (doc_id,))
            c.execute("DELETE FROM pages WHERE doc_id = ?", (doc_id,))
            c.execute("DELETE FROM documents WHERE id = ?", (doc_id,))
            return dict(r)

    def search_pages(self, query: str, doc_id: int | None = None, limit: int = 50) -> list[dict]:
        fts = quoted_and(query)
        if not fts:
            return []
        sql = ("SELECT c.doc_id, d.title, c.page_no, snippet(chunks_fts, 0, '[', ']', ' … ', 12) AS snippet "
               "FROM chunks_fts JOIN chunks c ON c.id = chunks_fts.rowid JOIN documents d ON d.id = c.doc_id "
               "WHERE chunks_fts MATCH ?")
        args: list = [fts]
        if doc_id is not None:
            sql += " AND c.doc_id = ?"
            args.append(int(doc_id))
        sql += " ORDER BY rank LIMIT ?"
        args.append(limit)
        with self._db() as c:
            return [dict(r) for r in c.execute(sql, args)]

    def passages(self, doc_id: int, question: str, first: int | None = None, last: int | None = None,
                 budget: int = 8000) -> tuple[list[dict], str]:
        """Passages to send to the model and how they were chosen: "all", "search" or "beginning"."""
        scope, args = "c.doc_id = ?", [int(doc_id)]
        if first is not None and last is not None:
            scope += " AND c.page_no BETWEEN ? AND ?"
            args += [int(first), int(last)]
        with self._db() as c:
            rows = [dict(r) for r in c.execute(f"SELECT c.id, c.page_no, c.seq, c.text FROM chunks c WHERE {scope} "
                                               "ORDER BY c.page_no, c.seq", args)]
            if sum(len(r["text"]) for r in rows) <= budget:
                return rows, "all"
            terms = search_terms(question)
            ranked = []
            if terms:
                ranked = [dict(r) for r in c.execute(
                    f"SELECT c.id, c.page_no, c.seq, c.text FROM chunks_fts JOIN chunks c ON c.id = chunks_fts.rowid "
                    f"WHERE chunks_fts MATCH ? AND {scope} ORDER BY rank LIMIT 40", [fts_or(terms)] + args)]
        mode = "search" if ranked else "beginning"
        picked, used = [], 0
        for r in ranked or rows:
            if picked and used + len(r["text"]) > budget:
                break  # the best passage is always kept, even if it alone exceeds the budget
            picked.append(r)
            used += len(r["text"])
        picked.sort(key=lambda r: (r["page_no"], r["seq"]))
        return picked, mode

    # ---- notes -----------------------------------------------------------
    def save_note(self, note: dict) -> int:
        values = {}
        for f in NOTE_FIELDS:
            v = note.get(f, "")
            if not isinstance(v, str) or len(v) > NOTE_LIMITS[f]:
                raise ValueError(f"Invalid {f}.")
            values[f] = v.strip() if f != "body" else v
        if not values["title"]:
            raise ValueError("Give the note a title.")
        doc_id, page_no = note.get("doc_id"), note.get("page_no")
        for v in (doc_id, page_no):
            if v is not None and (not isinstance(v, int) or isinstance(v, bool)):
                raise ValueError("Invalid document link.")
        with self._db() as c:
            if doc_id is not None:
                d = c.execute("SELECT page_count FROM documents WHERE id = ?", (doc_id,)).fetchone()
                if not d or (page_no is not None and not 1 <= page_no <= d[0]):
                    raise ValueError("The linked document or page does not exist.")
            else:
                page_no = None
            cols = (*NOTE_FIELDS, "doc_id", "page_no")
            vals = (*(values[f] for f in NOTE_FIELDS), doc_id, page_no)
            if note.get("id") is not None:
                cur = c.execute(f"UPDATE notes SET {', '.join(f'{k} = ?' for k in cols)}, updated_at = datetime('now') "
                                "WHERE id = ?", (*vals, int(note["id"])))
                if cur.rowcount != 1:
                    raise ValueError("That note no longer exists.")
                return int(note["id"])
            return c.execute(f"INSERT INTO notes({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))})", vals).lastrowid

    def list_notes(self, query: str = "", subject: str = "", course: str = "", tag: str = "",
                   ids: list[int] | None = None) -> list[dict]:
        sql = ("SELECT n.*, d.title AS doc_title FROM notes n LEFT JOIN documents d ON d.id = n.doc_id")
        where, args = [], []
        fts = quoted_and(query)
        if fts:
            where.append("n.id IN (SELECT rowid FROM notes_fts WHERE notes_fts MATCH ?)")
            args.append(fts)
        for col, val in (("subject", subject), ("course", course)):
            if val:
                where.append(f"n.{col} = ?")
                args.append(val)
        if tag:
            where.append("(',' || replace(n.tags, ' ', '') || ',') LIKE ?")
            args.append(f"%,{tag.replace(' ', '')},%")
        if ids is not None:
            where.append(f"n.id IN ({', '.join('?' * len(ids)) or 'NULL'})")
            args += [int(i) for i in ids]
        if where:
            sql += " WHERE " + " AND ".join(where)
        sql += " ORDER BY n.updated_at DESC, n.id DESC LIMIT 500"
        with self._db() as c:
            return [dict(r) for r in c.execute(sql, args)]

    def note_facets(self) -> dict:
        with self._db() as c:
            subjects = [r[0] for r in c.execute("SELECT DISTINCT subject FROM notes WHERE subject != '' ORDER BY 1")]
            courses = [r[0] for r in c.execute("SELECT DISTINCT course FROM notes WHERE course != '' ORDER BY 1")]
            tags = sorted({t.strip() for (s,) in c.execute("SELECT tags FROM notes") for t in s.split(",") if t.strip()})
        return {"subjects": subjects, "courses": courses, "tags": tags}

    def delete_note(self, note_id: int) -> bool:
        with self._db() as c:
            return c.execute("DELETE FROM notes WHERE id = ?", (int(note_id),)).rowcount == 1

    # ---- everything ------------------------------------------------------
    def search_all(self, query: str) -> dict:
        return {"pages": self.search_pages(query, limit=20), "notes": self.list_notes(query)[:20],
                "solutions": self.list_solutions(query, limit=20)}
