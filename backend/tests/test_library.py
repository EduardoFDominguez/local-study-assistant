"""Library, notes, citations and backup tests. Uses the PDF fixtures in tests/fixtures; no model runs."""
from __future__ import annotations

import json
import os
import shutil
import sqlite3
import tempfile
import unittest
import zipfile
import zlib
from pathlib import Path

FIXTURES = Path(__file__).resolve().parents[2] / "tests" / "fixtures"
TMP = Path(tempfile.mkdtemp(prefix="lsa-lib-"))
os.environ["STUDY_ASSISTANT_DATA"] = str(TMP)

from study_backend import library, server, transfer  # noqa: E402
from study_backend.store import Store  # noqa: E402

try:
    import pypdfium2  # noqa: F401
    HAVE_PDFIUM = True
except ImportError:
    HAVE_PDFIUM = False
needs_pdfium = unittest.skipUnless(HAVE_PDFIUM, "pypdfium2 not installed (use backend/.venv)")


def fresh_data_dir() -> Path:
    d = Path(tempfile.mkdtemp(prefix="lsa-data-", dir=TMP))
    os.environ["STUDY_ASSISTANT_DATA"] = str(d)
    server._store = None
    return d


class ChunkAndPngTests(unittest.TestCase):
    def test_chunks_respect_size_and_keep_all_words(self):
        text = "\n".join(f"Paragraph {i} " + "word " * 60 for i in range(10)) + "\n" + "x" * 2500
        parts = library.chunk_text(text, 1000)
        self.assertTrue(all(len(p) <= 1000 for p in parts))
        self.assertEqual("".join(text.split()), "".join("".join(parts).split()))

    def test_png_encoder_writes_a_valid_png(self):
        data = library.png_bytes(2, 1, 3, [bytes([255, 0, 0, 0, 255, 0])])
        self.assertTrue(data.startswith(library.PNG_MAGIC))
        idat = data[data.index(b"IDAT") + 4:]
        self.assertEqual(zlib.decompress(idat[: idat.index(b"IEND") - 8]), bytes([0, 255, 0, 0, 0, 255, 0]))

    def test_search_terms_drop_stopwords(self):
        self.assertEqual(library.search_terms("What is the kinetic energy of a moving car?"), ["kinetic", "energy", "moving", "car"])


@needs_pdfium
class ImportTests(unittest.TestCase):
    def setUp(self):
        self.data = fresh_data_dir()

    def test_text_pdf_is_imported_page_by_page(self):
        r = server.h_doc_import({"path": str(FIXTURES / "notes-doc.pdf")})
        self.assertEqual(r["doc"]["page_count"], 3)
        self.assertEqual(r["ocr_pages"], [])
        page2 = server.store().get_page(r["doc"]["id"], 2)
        self.assertIn("work-energy theorem", page2["text"])
        self.assertEqual(page2["method"], "text")
        self.assertTrue((self.data / "library" / r["doc"]["file_name"]).exists())

    def test_duplicate_import_returns_existing_document(self):
        a = server.h_doc_import({"path": str(FIXTURES / "notes-doc.pdf")})
        b = server.h_doc_import({"path": str(FIXTURES / "notes-doc.pdf")})
        self.assertTrue(b["duplicate"])
        self.assertEqual(a["doc"]["id"], b["doc"]["id"])

    def test_scanned_pdf_and_image_need_ocr(self):
        r = server.h_doc_import({"path": str(FIXTURES / "scanned.pdf")})
        self.assertEqual(r["ocr_pages"], [1])
        img = server.h_doc_import({"path": str(FIXTURES / "question.png")})
        self.assertEqual((img["doc"]["kind"], img["ocr_pages"]), ("image", [1]))
        server.h_doc_set_text({"id": r["doc"]["id"], "page": 1, "text": "A train travels 240 kilometers"})
        self.assertEqual(server.store().get_page(r["doc"]["id"], 1)["method"], "ocr")
        self.assertEqual(server.store().pages_without_text(r["doc"]["id"]), [])

    def test_page_image_renders_png(self):
        doc = server.h_doc_import({"path": str(FIXTURES / "notes-doc.pdf")})["doc"]
        p = server.h_doc_page({"id": doc["id"], "page": 1, "scale": 0.5})
        import base64
        self.assertTrue(base64.b64decode(p["image"]).startswith(library.PNG_MAGIC))
        with self.assertRaises(ValueError):
            server.h_doc_page({"id": doc["id"], "page": 99})

    def test_bad_files_are_refused_with_clear_messages(self):
        tmp = Path(tempfile.mkdtemp(dir=TMP))
        truncated = tmp / "truncated.pdf"
        truncated.write_bytes((FIXTURES / "notes-doc.pdf").read_bytes()[:1500])
        empty = tmp / "empty.pdf"
        empty.write_bytes(b"")
        exe = tmp / "tool.exe"
        exe.write_bytes(b"MZ")
        cases = {
            FIXTURES / "encrypted.pdf": "password-protected",
            FIXTURES / "broken.pdf": "don't match",
            truncated: "could not be opened",
            empty: "empty",
            exe: "unsupported file type",
            tmp / "missing.pdf": "not found",
        }
        for path, expected in cases.items():
            with self.assertRaises(ValueError, msg=path.name) as ctx:
                server.h_doc_import({"path": str(path)})
            self.assertIn(expected, str(ctx.exception), path.name)
        self.assertEqual(server.store().list_documents(), [])

    def test_oversized_file_is_refused(self):
        tmp = Path(tempfile.mkdtemp(dir=TMP)) / "big.png"
        with tmp.open("wb") as f:
            f.write(library.PNG_MAGIC)
            f.seek(library.MAX_IMAGE_BYTES + 1)
            f.write(b"\0")
        with self.assertRaises(ValueError) as ctx:
            server.h_doc_import({"path": str(tmp)})
        self.assertIn("larger than", str(ctx.exception))

    def test_delete_removes_pages_file_and_unlinks_notes(self):
        doc = server.h_doc_import({"path": str(FIXTURES / "notes-doc.pdf")})["doc"]
        nid = server.store().save_note({"title": "n", "doc_id": doc["id"], "page_no": 2})
        server.h_doc_delete({"id": doc["id"]})
        self.assertFalse((self.data / "library" / doc["file_name"]).exists())
        self.assertEqual(server.store().search_pages("momentum"), [])
        note = server.store().list_notes(ids=[nid])[0]
        self.assertEqual((note["doc_id"], note["page_no"]), (None, None))


@needs_pdfium
class RetrievalAndCitationTests(unittest.TestCase):
    def setUp(self):
        fresh_data_dir()
        self.doc = server.h_doc_import({"path": str(FIXTURES / "notes-doc.pdf")})["doc"]

    def test_search_finds_the_right_page(self):
        hits = server.h_doc_search({"query": "momentum conserved", "id": self.doc["id"]})
        self.assertEqual(hits[0]["page_no"], 3)
        self.assertEqual(server.h_doc_search({"query": '" OR 1=1 --'}), [])

    def test_small_scope_sends_all_text_with_labelled_pages(self):
        ctx, sources, mode = server.document_context({"id": self.doc["id"], "first": 2, "last": 3}, "anything")
        self.assertEqual(mode, "all")
        self.assertEqual([s["page"] for s in sources], [2, 3])
        self.assertIn("[S1] (notes-doc, page 2)", ctx)

    def test_large_scope_retrieves_matching_passages(self):
        rows, mode = server.store().passages(self.doc["id"], "kinetic energy velocity", budget=150)
        self.assertEqual(mode, "search")
        self.assertEqual({r["page_no"] for r in rows}, {2})
        rows, mode = server.store().passages(self.doc["id"], "zzzz", budget=150)
        self.assertEqual((mode, rows[0]["page_no"]), ("beginning", 1))

    def test_bad_page_ranges_are_refused(self):
        for doc in ({"id": self.doc["id"], "first": 0, "last": 1}, {"id": self.doc["id"], "first": 3, "last": 2},
                    {"id": self.doc["id"], "first": 1}, {"id": 9999}):
            with self.assertRaises(ValueError, msg=str(doc)):
                server.document_context(doc, "q")

    def test_citations_outside_the_sources_are_flagged(self):
        sources = [{"label": "S1"}, {"label": "S2"}]
        r = server.check_citations("Energy [S2] and momentum [S7], again [S2].", sources)
        self.assertEqual(r, {"cited": ["S2"], "invalid_citations": ["S7"]})


class NotesTests(unittest.TestCase):
    def setUp(self):
        fresh_data_dir()
        self.s = server.store()

    def test_create_update_filter_search_delete(self):
        a = self.s.save_note({"title": "Derivatives", "body": "Power rule", "subject": "Math", "course": "MATH 101", "tags": "calc, exam"})
        self.s.save_note({"title": "Vectors", "body": "Dot product", "subject": "Physics", "tags": "exam"})
        self.assertEqual([n["title"] for n in self.s.list_notes(subject="Math")], ["Derivatives"])
        self.assertEqual(len(self.s.list_notes(tag="exam")), 2)
        self.assertEqual([n["id"] for n in self.s.list_notes("power")], [a])
        self.s.save_note({"id": a, "title": "Derivatives v2", "body": "Chain rule"})
        self.assertEqual(self.s.list_notes("chain")[0]["title"], "Derivatives v2")
        self.assertEqual(self.s.list_notes("power"), [])
        self.assertEqual(self.s.note_facets()["tags"], ["exam"])
        self.assertTrue(self.s.delete_note(a))
        self.assertFalse(self.s.delete_note(a))

    def test_invalid_notes_are_refused(self):
        for bad in ({"title": ""}, {"title": "x", "body": 5}, {"title": "x" * 301}, {"title": "x", "doc_id": 999},
                    {"title": "x", "doc_id": "1"}, {"id": 12345, "title": "gone"}):
            with self.assertRaises(ValueError, msg=str(bad)):
                self.s.save_note(bad)

    def test_markdown_export(self):
        self.s.save_note({"title": "Limits", "body": "$\\lim_{x\\to0}$", "course": "MATH 101"})
        out = TMP / "export.md"
        r = transfer.export_notes(self.s.list_notes(), str(out))
        text = out.read_text(encoding="utf-8")
        self.assertEqual(r["count"], 1)
        self.assertIn("# Limits", text)
        self.assertIn("- Course: MATH 101", text)
        with self.assertRaises(ValueError):
            transfer.export_notes(self.s.list_notes(), str(TMP / "export.txt"))
        with self.assertRaises(ValueError):
            transfer.export_notes([], str(out))

    def test_history_stars_and_clear(self):
        a = self.s.save_solution("kept", "", "a", "m", starred=True)
        b = self.s.save_solution("auto", "", "b", "m")
        self.assertEqual([r["id"] for r in self.s.list_solutions(starred_only=True)], [a])
        self.assertTrue(self.s.star_solution(b, True))
        self.assertTrue(self.s.star_solution(b, False))
        self.assertEqual(self.s.clear_history(), 1)
        self.assertEqual([r["id"] for r in self.s.list_solutions()], [a])

    def test_solution_update(self):
        sid = self.s.save_solution("q", "", "old", "m")
        self.assertTrue(self.s.update_solution(sid, "q2", "new answer"))
        self.assertEqual(self.s.list_solutions("new")[0]["question"], "q2")
        with self.assertRaises(ValueError):
            self.s.update_solution(sid, "q", " ")


class ConcurrentStartTests(unittest.TestCase):
    def test_parallel_first_requests_migrate_once(self):
        # Smoke test only: the race this guards against (seen once in the real app) did not
        # reproduce in 20 runs here without the lock, so a pass does not prove the lock works.
        import threading
        fresh_data_dir()
        errors = []

        def first_call():
            try:
                server.h_doc_list({})
            except Exception as e:  # noqa: BLE001
                errors.append(e)

        threads = [threading.Thread(target=first_call) for _ in range(8)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(errors, [])


class BackupTests(unittest.TestCase):
    def setUp(self):
        self.data = fresh_data_dir()
        self.s = server.store()

    def test_backup_and_restore_round_trip(self):
        self.s.save_note({"title": "Keep me"})
        if HAVE_PDFIUM:
            server.h_doc_import({"path": str(FIXTURES / "notes-doc.pdf")})
        backup = TMP / f"b-{id(self)}.zip"
        transfer.create_backup(self.data, str(backup))
        self.s.save_note({"title": "Made after the backup"})
        if HAVE_PDFIUM:
            server.h_doc_delete({"id": self.s.list_documents()[0]["id"]})
        r = transfer.restore_backup(self.data, str(backup))
        self.assertEqual([n["title"] for n in self.s.list_notes()], ["Keep me"])
        if HAVE_PDFIUM:
            doc = self.s.list_documents()[0]
            self.assertTrue((self.data / "library" / doc["file_name"]).exists())
        safety = Path(r["safety_backup"])
        self.assertTrue(safety.exists())
        with zipfile.ZipFile(safety) as z:
            self.assertIn("study.db", z.namelist())

    def _zip(self, entries: dict) -> Path:
        p = Path(tempfile.mkdtemp(dir=TMP)) / "bad.zip"
        with zipfile.ZipFile(p, "w") as z:
            for name, data in entries.items():
                z.writestr(name, data)
        return p

    def test_unsafe_or_foreign_backups_are_refused_and_data_kept(self):
        self.s.save_note({"title": "Still here"})
        manifest = json.dumps({"app": "local-study-assistant"})
        db_bytes = (self.data / "study.db").read_bytes()
        bad = [
            self._zip({"manifest.json": manifest, "study.db": db_bytes, "../evil.txt": "x"}),
            self._zip({"manifest.json": manifest, "study.db": db_bytes, "library/../../evil.pdf": "x"}),
            self._zip({"manifest.json": json.dumps({"app": "other"}), "study.db": db_bytes}),
            self._zip({"manifest.json": manifest, "study.db": b"not a database at all, just text"}),
            self._zip({"readme.txt": "hi"}),
        ]
        for p in bad:
            with self.assertRaises(ValueError, msg=p):
                transfer.restore_backup(self.data, str(p))
        not_zip = Path(tempfile.mkdtemp(dir=TMP)) / "x.zip"
        not_zip.write_text("plain text")
        with self.assertRaises(ValueError):
            transfer.restore_backup(self.data, str(not_zip))
        self.assertEqual([n["title"] for n in self.s.list_notes()], ["Still here"])
        self.assertFalse((TMP / "evil.txt").exists())

    def test_newer_schema_is_refused(self):
        newer = Path(tempfile.mkdtemp(dir=TMP)) / "study.db"
        shutil.copy(self.data / "study.db", newer)
        c = sqlite3.connect(newer)
        c.execute("PRAGMA user_version = 99")
        c.commit()
        c.close()
        p = self._zip({"manifest.json": json.dumps({"app": "local-study-assistant"}), "study.db": newer.read_bytes()})
        with self.assertRaises(ValueError) as ctx:
            transfer.restore_backup(self.data, str(p))
        self.assertIn("newer version", str(ctx.exception))


if __name__ == "__main__":
    unittest.main()
