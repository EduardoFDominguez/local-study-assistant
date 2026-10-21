import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { call, type Doc, type DocQuestion, type ImportResult, type Note, type PageData, type PageHit } from "./backend";
import type { OpenPage } from "./Workspace";

type Progress = { file: string; index: number; files: number; phase: string; page: number; pages: number };
type Scope = "page" | "range" | "all";

const METHOD_LABEL = { text: "PDF text layer", ocr: "Windows OCR (check for errors)", none: "no text found" };

export function describeImport(r: ImportResult): string {
  if (r.error && !r.doc_id) return `${r.file}: ${r.error}`;
  if (r.duplicate) return `${r.file}: already in the library as "${r.title}".`;
  let s = `${r.file}: ${r.pages} page${r.pages === 1 ? "" : "s"} imported`;
  if (r.ocr_pages) s += `, ${r.ocr_pages} read with OCR`;
  if (r.ocr_empty) s += `, ${r.ocr_empty} with no readable text`;
  return s + "." + (r.error ? ` ${r.error}` : "");
}

export function Library({ openPage, onNewNote }: { openPage: OpenPage | null; onNewNote: (n: Note) => void }) {
  const [docs, setDocs] = useState<Doc[]>([]);
  const [docId, setDocId] = useState<number | null>(null);
  const [page, setPage] = useState(1);
  const [pageData, setPageData] = useState<PageData | null>(null);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState<Progress | null>(null);
  const [results, setResults] = useState<ImportResult[]>([]);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<PageHit[]>([]);
  const [question, setQuestion] = useState("");
  const [scope, setScope] = useState<Scope>("page");
  const [range, setRange] = useState({ first: 1, last: 1 });
  const [askNote, setAskNote] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [showText, setShowText] = useState(false);

  const doc = docs.find((d) => d.id === docId) ?? null;

  const loadDocs = useCallback(async () => {
    try {
      const list = await call<Doc[]>("documents.list");
      setDocs(list);
      setDocId((cur) => (cur && list.some((d) => d.id === cur) ? cur : (list[0]?.id ?? null)));
    } catch (e) {
      setError(String(e));
    }
  }, []);

  useEffect(() => {
    loadDocs();
    const un = listen<Progress>("import-progress", (e) => setProgress(e.payload.phase === "done" ? null : e.payload));
    return () => {
      un.then((f) => f());
    };
  }, [loadDocs]);

  useEffect(() => {
    if (openPage) {
      setDocId(openPage.doc_id);
      setPage(openPage.page);
    }
  }, [openPage]);

  useEffect(() => {
    setConfirmDelete(false);
    setHits([]);
    setQuery("");
  }, [docId]);

  useEffect(() => {
    if (docId == null) {
      setPageData(null);
      return;
    }
    let live = true;
    setPageData(null);
    call<PageData>("documents.page", { id: docId, page }).then(
      (d) => live && (setPageData(d), setError("")),
      (e) => live && setError(String(e)),
    );
    return () => {
      live = false;
    };
  }, [docId, page]);

  useEffect(() => {
    if (docId == null || !query.trim()) {
      setHits([]);
      return;
    }
    const t = setTimeout(() => call<PageHit[]>("documents.search", { id: docId, query }).then(setHits, (e) => setError(String(e))), 250);
    return () => clearTimeout(t);
  }, [docId, query]);

  async function importFiles() {
    setError("");
    try {
      const r = await invoke<ImportResult[]>("import_documents");
      setResults(r);
      await loadDocs();
      const first = r.find((x) => x.doc_id);
      if (first?.doc_id) {
        setDocId(first.doc_id);
        setPage(1);
      }
    } catch (e) {
      setError(String(e));
    }
  }

  async function removeDoc() {
    if (!doc) return;
    try {
      await call("documents.delete", { id: doc.id });
      setDocId(null);
      await loadDocs();
    } catch (e) {
      setError(String(e));
    }
  }

  async function ask(text: string) {
    if (!doc || !text.trim()) return;
    const q: DocQuestion = {
      doc_id: doc.id,
      title: doc.title,
      first: scope === "all" ? null : scope === "page" ? page : Math.min(range.first, range.last),
      last: scope === "all" ? null : scope === "page" ? page : Math.max(range.first, range.last),
      question: text.trim(),
    };
    await emitTo("sidebar", "ask-document", q);
    setAskNote("Sent to the sidebar. The answer appears there with its sources.");
    setTimeout(() => setAskNote(""), 4000);
  }

  const count = doc?.page_count ?? 0;
  const clampPage = (n: number) => Math.min(Math.max(1, Math.round(n) || 1), count || 1);

  return (
    <div className="library">
      <aside className="doc-list">
        <button className="primary" onClick={importFiles} disabled={!!progress}>
          Import PDF or image…
        </button>
        {progress && (
          <div className="notice">
            <div>
              {progress.phase === "ocr" ? `OCR page ${progress.page} of ${progress.pages}` : "Reading"} · {progress.file} ({progress.index}/{progress.files})
            </div>
            {progress.phase === "ocr" && <progress value={progress.page} max={progress.pages} />}
            <button onClick={() => invoke("cancel_import")}>Stop OCR</button>
          </div>
        )}
        {results.length > 0 && (
          <ul className="import-results">
            {results.map((r, i) => (
              <li key={i} className={r.error && !r.doc_id ? "error-text" : ""}>
                {describeImport(r)}
              </li>
            ))}
          </ul>
        )}
        {docs.length === 0 && <p className="empty">No documents yet. Import a PDF, PNG or JPEG. Files are copied into the app's data folder.</p>}
        <ul className="docs">
          {docs.map((d) => (
            <li key={d.id}>
              <button className={d.id === docId ? "active" : ""} onClick={() => (setDocId(d.id), setPage(1))}>
                <span className="doc-title">{d.title}</span>
                <span className="muted">
                  {d.kind === "pdf" ? "PDF" : "Image"} · {d.page_count} p.{d.ocr_pages ? ` · ${d.ocr_pages} OCR` : ""}
                  {d.empty_pages ? ` · ${d.empty_pages} without text` : ""}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </aside>

      <section className="doc-view">
        {error && <p className="notice warn">{error}</p>}
        {doc && (
          <>
            <header className="doc-toolbar">
              <strong className="doc-title" title={doc.title}>
                {doc.title}
              </strong>
              <button onClick={() => setPage(clampPage(page - 1))} disabled={page <= 1} aria-label="Previous page">
                ‹
              </button>
              <label className="page-input">
                Page <input type="number" min={1} max={count} value={page} onChange={(e) => setPage(clampPage(Number(e.target.value)))} /> of {count}
              </label>
              <button onClick={() => setPage(clampPage(page + 1))} disabled={page >= count} aria-label="Next page">
                ›
              </button>
              <input className="doc-search" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search this document" aria-label="Search this document" />
              {confirmDelete ? (
                <>
                  <button className="danger" onClick={removeDoc}>
                    Delete permanently
                  </button>
                  <button onClick={() => setConfirmDelete(false)}>Keep</button>
                </>
              ) : (
                <button onClick={() => setConfirmDelete(true)}>Delete</button>
              )}
            </header>
            {hits.length > 0 && (
              <ul className="hits">
                {hits.map((h, i) => (
                  <li key={i}>
                    <button onClick={() => setPage(h.page_no)}>
                      <strong>p. {h.page_no}</strong> <span className="muted">{h.snippet}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {query.trim() && hits.length === 0 && <p className="muted">No matches in this document.</p>}

            <div className="page-area">
              <div className="page-image">{pageData ? <img src={`data:${pageData.mime};base64,${pageData.image}`} alt={`Page ${page} of ${doc.title}`} /> : <p className="muted">Rendering page…</p>}</div>
              <div className="page-side">
                <div className="ask-box">
                  <h3>Ask about this document</h3>
                  <div className="scope" role="radiogroup" aria-label="Pages to use">
                    {(
                      [
                        ["page", `This page (${page})`],
                        ["range", "Pages"],
                        ["all", "Whole document"],
                      ] as const
                    ).map(([v, label]) => (
                      <label key={v}>
                        <input type="radio" name="scope" checked={scope === v} onChange={() => setScope(v)} /> {label}
                      </label>
                    ))}
                    {scope === "range" && (
                      <span className="range">
                        <input type="number" min={1} max={count} value={range.first} onChange={(e) => setRange({ ...range, first: clampPage(Number(e.target.value)) })} aria-label="First page" />
                        to
                        <input type="number" min={1} max={count} value={range.last} onChange={(e) => setRange({ ...range, last: clampPage(Number(e.target.value)) })} aria-label="Last page" />
                      </span>
                    )}
                  </div>
                  <textarea value={question} onChange={(e) => setQuestion(e.target.value)} rows={3} placeholder="Question about the selected pages" />
                  <div className="actions">
                    <button className="primary" onClick={() => ask(question)} disabled={!question.trim()}>
                      Ask in sidebar
                    </button>
                    <button onClick={() => ask("Summarize the main points of these pages for studying.")}>Summarize</button>
                    <button
                      onClick={() =>
                        onNewNote({ title: `${doc.title}, page ${page}`, body: "", subject: "", course: "", tags: "", doc_id: doc.id, page_no: page })
                      }
                    >
                      New note for this page
                    </button>
                  </div>
                  {askNote && <p className="muted">{askNote}</p>}
                  {scope === "all" && count > 8 && <p className="hint">For a long document, the question's words pick the most relevant passages; not every page is sent.</p>}
                </div>
                <button className="section-toggle" onClick={() => setShowText(!showText)} aria-expanded={showText}>
                  {showText ? "▾" : "▸"} Extracted text {pageData ? `(${METHOD_LABEL[pageData.method]})` : ""}
                </button>
                {showText && pageData && <pre className="page-text">{pageData.text || "No text was found on this page."}</pre>}
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
