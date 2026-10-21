import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { call, type Facets, type Note } from "./backend";
import { Answer } from "./Answer";

const EMPTY: Note = { title: "", body: "", subject: "", course: "", tags: "", doc_id: null, page_no: null };

export function Notes({ draft, onDraftUsed, onOpenPage }: { draft: Note | null; onDraftUsed: () => void; onOpenPage: (doc: number, page: number) => void }) {
  const [notes, setNotes] = useState<Note[]>([]);
  const [facets, setFacets] = useState<Facets>({ subjects: [], courses: [], tags: [] });
  const [filter, setFilter] = useState({ query: "", subject: "", course: "", tag: "" });
  const [editing, setEditing] = useState<Note | null>(null);
  const [preview, setPreview] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    try {
      const r = await call<{ notes: Note[]; facets: Facets }>("notes.list", filter);
      setNotes(r.notes);
      setFacets(r.facets);
    } catch (e) {
      setMessage(String(e));
    }
  }, [filter]);

  useEffect(() => {
    const t = setTimeout(load, 200);
    return () => clearTimeout(t);
  }, [load]);

  useEffect(() => {
    if (draft) {
      setEditing(draft);
      setPreview(false);
      onDraftUsed();
    }
  }, [draft, onDraftUsed]);

  async function save() {
    if (!editing) return;
    try {
      const r = await call<{ id: number }>("notes.save", { note: editing });
      setEditing({ ...editing, id: r.id });
      setMessage("Saved.");
      load();
    } catch (e) {
      setMessage(String(e));
    }
  }

  async function remove() {
    if (editing?.id == null) return;
    try {
      await call("notes.delete", { id: editing.id });
      setEditing(null);
      setConfirmDelete(false);
      load();
    } catch (e) {
      setMessage(String(e));
    }
  }

  async function exportShown() {
    try {
      const r = await invoke<{ path: string; count: number } | null>("export_notes", { ids: notes.map((n) => n.id!) });
      if (r) setMessage(`Exported ${r.count} notes to ${r.path}`);
    } catch (e) {
      setMessage(String(e));
    }
  }

  const select = (key: "subject" | "course" | "tag", values: string[], label: string) => (
    <select value={filter[key]} onChange={(e) => setFilter({ ...filter, [key]: e.target.value })} aria-label={label}>
      <option value="">All {label.toLowerCase()}</option>
      {values.map((v) => (
        <option key={v}>{v}</option>
      ))}
    </select>
  );

  return (
    <div className="notes">
      <aside className="note-list">
        <div className="actions">
          <button className="primary" onClick={() => (setEditing({ ...EMPTY }), setPreview(false), setMessage(""))}>
            New note
          </button>
          <button onClick={exportShown} disabled={!notes.length} title="Export the notes in this list to one Markdown file">
            Export list…
          </button>
        </div>
        <input type="search" value={filter.query} onChange={(e) => setFilter({ ...filter, query: e.target.value })} placeholder="Search notes" aria-label="Search notes" />
        <div className="filters">
          {select("subject", facets.subjects, "Subjects")}
          {select("course", facets.courses, "Courses")}
          {select("tag", facets.tags, "Tags")}
        </div>
        {notes.length === 0 && <p className="empty">No notes match.</p>}
        <ul className="docs">
          {notes.map((n) => (
            <li key={n.id}>
              <button className={n.id === editing?.id ? "active" : ""} onClick={() => (setEditing(n), setPreview(true), setConfirmDelete(false), setMessage(""))}>
                <span className="doc-title">{n.title}</span>
                <span className="muted">{[n.course, n.subject, n.updated_at?.slice(0, 10)].filter(Boolean).join(" · ")}</span>
              </button>
            </li>
          ))}
        </ul>
      </aside>

      <section className="note-editor">
        {!editing && <p className="empty">Choose a note or create one.</p>}
        {editing && (
          <>
            <input className="note-title" value={editing.title} onChange={(e) => setEditing({ ...editing, title: e.target.value })} placeholder="Title" aria-label="Title" />
            <div className="note-meta">
              <input value={editing.subject} onChange={(e) => setEditing({ ...editing, subject: e.target.value })} placeholder="Subject" aria-label="Subject" list="subjects" />
              <input value={editing.course} onChange={(e) => setEditing({ ...editing, course: e.target.value })} placeholder="Course" aria-label="Course" list="courses" />
              <input value={editing.tags} onChange={(e) => setEditing({ ...editing, tags: e.target.value })} placeholder="Tags, comma separated" aria-label="Tags" />
              <datalist id="subjects">{facets.subjects.map((s) => <option key={s} value={s} />)}</datalist>
              <datalist id="courses">{facets.courses.map((s) => <option key={s} value={s} />)}</datalist>
            </div>
            {editing.doc_id != null && (
              <p className="muted">
                Linked to {editing.doc_title ?? "a document"}
                {editing.page_no ? `, page ${editing.page_no}` : ""}.{" "}
                <button onClick={() => onOpenPage(editing.doc_id!, editing.page_no ?? 1)}>Open page</button>{" "}
                <button onClick={() => setEditing({ ...editing, doc_id: null, page_no: null, doc_title: null })}>Unlink</button>
              </p>
            )}
            <div className="actions">
              <button onClick={() => setPreview(!preview)}>{preview ? "Edit" : "Preview"}</button>
            </div>
            {preview ? (
              <div className="note-preview">
                <Answer text={editing.body || "_Empty note._"} />
              </div>
            ) : (
              <textarea className="note-body" value={editing.body} onChange={(e) => setEditing({ ...editing, body: e.target.value })} placeholder="Write in Markdown. Math: $x^2$" aria-label="Note text" />
            )}
            <div className="actions">
              <button className="primary" onClick={save}>
                Save note
              </button>
              {editing.id != null &&
                (confirmDelete ? (
                  <>
                    <button className="danger" onClick={remove}>
                      Delete permanently
                    </button>
                    <button onClick={() => setConfirmDelete(false)}>Keep</button>
                  </>
                ) : (
                  <button onClick={() => setConfirmDelete(true)}>Delete</button>
                ))}
              {message && <span className="muted">{message}</span>}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
