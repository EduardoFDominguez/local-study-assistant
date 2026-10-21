import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { call, OPEN_PAGE_KEY, type Note, type PageHit, type Solution } from "./backend";
import { Library } from "./Library";
import { Notes } from "./Notes";
import { Answer } from "./Answer";
import { useTheme } from "./theme";

type Tab = "library" | "notes" | "search" | "data";
export type OpenPage = { doc_id: number; page: number; at: number };

function readOpenPage(): OpenPage | null {
  try {
    const v = localStorage.getItem(OPEN_PAGE_KEY);
    return v ? (JSON.parse(v) as OpenPage) : null;
  } catch {
    return null;
  }
}

/** The larger study window: library, notes, search and data tools. */
export function Workspace() {
  const [tab, setTab] = useState<Tab>("library");
  const [openPage, setOpenPage] = useState<OpenPage | null>(readOpenPage);
  const [noteDraft, setNoteDraft] = useState<Note | null>(null);
  const [theme, toggleTheme] = useTheme();

  useEffect(() => {
    // The sidebar asks for a page by writing to localStorage, which fires "storage" here.
    const onStorage = (e: StorageEvent) => {
      if (e.key === OPEN_PAGE_KEY && e.newValue) {
        setOpenPage(JSON.parse(e.newValue));
        setTab("library");
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  function goToPage(doc_id: number, page: number) {
    setOpenPage({ doc_id, page, at: Date.now() });
    setTab("library");
  }

  function newNote(n: Note) {
    setNoteDraft(n);
    setTab("notes");
  }

  return (
    <div className="workspace">
      <nav className="tabs ws-tabs" role="tablist">
        {(
          [
            ["library", "Library"],
            ["notes", "Notes"],
            ["search", "Search"],
            ["data", "Backup"],
          ] as const
        ).map(([t, label]) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? "active" : ""} onClick={() => setTab(t)}>
            {label}
          </button>
        ))}
        <button className="tab-right" onClick={toggleTheme}>
          {theme === "dark" ? "Light mode" : "Dark mode"}
        </button>
      </nav>
      <main className="ws-content">
        <div hidden={tab !== "library"} className="fill">
          <Library openPage={openPage} onNewNote={newNote} />
        </div>
        {tab === "notes" && <Notes draft={noteDraft} onDraftUsed={() => setNoteDraft(null)} onOpenPage={goToPage} />}
        {tab === "search" && <SearchAll onOpenPage={goToPage} onOpenNotes={() => setTab("notes")} />}
        {tab === "data" && <DataTools />}
      </main>
    </div>
  );
}

function SearchAll({ onOpenPage, onOpenNotes }: { onOpenPage: (d: number, p: number) => void; onOpenNotes: () => void }) {
  const [query, setQuery] = useState("");
  const [res, setRes] = useState<{ pages: PageHit[]; notes: Note[]; solutions: Solution[] } | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!query.trim()) {
      setRes(null);
      return;
    }
    const t = setTimeout(() => {
      call<{ pages: PageHit[]; notes: Note[]; solutions: Solution[] }>("search.all", { query }).then(
        (r) => {
          setRes(r);
          setError("");
        },
        (e) => setError(String(e)),
      );
    }, 250);
    return () => clearTimeout(t);
  }, [query]);

  return (
    <div className="ws-pad">
      <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search documents, notes and saved solutions" aria-label="Search everything" autoFocus />
      {error && <p className="error-text">{error}</p>}
      {res && (
        <div className="search-groups">
          <section>
            <h3>Document pages ({res.pages.length})</h3>
            {res.pages.map((h, i) => (
              <button key={i} className="hit" onClick={() => onOpenPage(h.doc_id, h.page_no)}>
                <strong>
                  {h.title}, page {h.page_no}
                </strong>
                <span className="muted">{h.snippet}</span>
              </button>
            ))}
          </section>
          <section>
            <h3>Notes ({res.notes.length})</h3>
            {res.notes.map((n) => (
              <button key={n.id} className="hit" onClick={onOpenNotes}>
                <strong>{n.title}</strong>
                <span className="muted">{[n.subject, n.course, n.tags].filter(Boolean).join(" · ")}</span>
              </button>
            ))}
          </section>
          <section>
            <h3>Saved solutions ({res.solutions.length})</h3>
            {res.solutions.map((s) => (
              <div key={s.id}>
                <button className="hit" onClick={() => setOpen(open === s.id ? null : s.id)}>
                  <strong>{s.question.split("\n")[0].slice(0, 140)}</strong>
                  <span className="muted">{s.source || s.created_at.slice(0, 10)}</span>
                </button>
                {open === s.id && (
                  <div className="saved-body">
                    <Answer text={s.answer} />
                  </div>
                )}
              </div>
            ))}
          </section>
        </div>
      )}
    </div>
  );
}

function DataTools() {
  const [message, setMessage] = useState("");
  const [confirmRestore, setConfirmRestore] = useState(false);
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<string | null>) {
    setBusy(true);
    setMessage("");
    try {
      const m = await action();
      if (m) setMessage(m);
    } catch (e) {
      setMessage(`Failed: ${e}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="ws-pad data-tools">
      <h3>Back up and move study data</h3>
      <p>
        A backup is one .zip file with all documents, notes, saved solutions and the search index. To move your study data between computers, back up on one
        and restore on the other. Settings are per computer and are not included.
      </p>
      <div className="actions">
        <button
          className="primary"
          disabled={busy}
          onClick={() => run(async () => {
            const r = await invoke<{ path: string } | null>("backup_data");
            return r ? `Backup saved to ${r.path}` : null;
          })}
        >
          Back up all data…
        </button>
        <button
          disabled={busy}
          onClick={() => run(async () => {
            const r = await invoke<{ path: string; count: number } | null>("export_notes", { ids: null });
            return r ? `Exported ${r.count} notes to ${r.path}` : null;
          })}
        >
          Export all notes as Markdown…
        </button>
      </div>

      <h3>Restore from a backup</h3>
      <p>Restoring replaces all documents, notes and saved solutions on this computer with the backup's contents. It does not merge. The current data is saved to the app's backups folder first.</p>
      {confirmRestore ? (
        <div className="actions">
          <button
            className="danger"
            disabled={busy}
            onClick={() => run(async () => {
              setConfirmRestore(false);
              const r = await invoke<{ restored_from: string; safety_backup: string } | null>("restore_data");
              return r ? `Restored from ${r.restored_from}. Your previous data was saved to ${r.safety_backup}. Reopen the sidebar's Saved tab to see the restored solutions.` : null;
            })}
          >
            Choose a backup and replace my data
          </button>
          <button onClick={() => setConfirmRestore(false)}>Cancel</button>
        </div>
      ) : (
        <button onClick={() => setConfirmRestore(true)} disabled={busy}>
          Restore from backup…
        </button>
      )}
      {busy && <p className="muted">Working…</p>}
      {message && <p className="notice">{message}</p>}
    </div>
  );
}
