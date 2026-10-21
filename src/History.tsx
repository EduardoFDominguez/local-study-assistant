import { useEffect, useState } from "react";
import { call, type Solution } from "./backend";
import { AnswerCard } from "./Answer";

type Item = Solution & { starred: number };

/** Every finished answer, newest first. Starred ones survive "Clear history". */
export function History() {
  const [query, setQuery] = useState("");
  const [starredOnly, setStarredOnly] = useState(false);
  const [items, setItems] = useState<Item[]>([]);
  const [open, setOpen] = useState<number | null>(null);
  const [confirming, setConfirming] = useState<number | "clear" | null>(null);
  const [edit, setEdit] = useState<{ id: number; question: string; answer: string } | null>(null);
  const [message, setMessage] = useState("");

  async function load() {
    try {
      setItems(await call<Item[]>("solutions.list", { query, starred_only: starredOnly }));
    } catch (e) {
      setMessage(String(e));
    }
  }

  useEffect(() => {
    const t = setTimeout(load, 200);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, starredOnly]);

  async function act(fn: () => Promise<unknown>, done?: string) {
    try {
      await fn();
      setConfirming(null);
      setMessage(done ?? "");
      load();
    } catch (e) {
      setMessage(String(e));
    }
  }

  return (
    <div className="saved">
      <div className="history-bar">
        <div className="segmented" role="radiogroup" aria-label="Show">
          <button role="radio" aria-checked={!starredOnly} className={!starredOnly ? "on" : ""} onClick={() => setStarredOnly(false)}>
            All
          </button>
          <button role="radio" aria-checked={starredOnly} className={starredOnly ? "on" : ""} onClick={() => setStarredOnly(true)}>
            ★ Starred
          </button>
        </div>
        {confirming === "clear" ? (
          <span className="actions">
            <button
              className="danger"
              onClick={() =>
                act(async () => {
                  const r = await call<{ deleted: number }>("solutions.clear_history");
                  setMessage(`Removed ${r.deleted} unstarred answers.`);
                })
              }
            >
              Delete unstarred
            </button>
            <button onClick={() => setConfirming(null)}>Keep</button>
          </span>
        ) : (
          <button className="link-button" onClick={() => setConfirming("clear")} title="Delete every answer that is not starred">
            Clear history
          </button>
        )}
      </div>
      <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search history" aria-label="Search history" />
      {message && <p className="muted">{message}</p>}
      {items.length === 0 && (
        <p className="empty">{query ? "Nothing matches." : starredOnly ? "Star an answer to keep it here." : "Answers appear here automatically once they finish."}</p>
      )}
      <ul className="saved-list">
        {items.map((s) => (
          <li key={s.id}>
            <div className="history-row">
              <button
                className={`star ${s.starred ? "on" : ""}`}
                onClick={() => act(() => call("solutions.star", { id: s.id, starred: !s.starred }))}
                aria-pressed={!!s.starred}
                title={s.starred ? "Unstar" : "Star to keep"}
              >
                {s.starred ? "★" : "☆"}
              </button>
              <button className="saved-title" onClick={() => setOpen(open === s.id ? null : s.id)} aria-expanded={open === s.id}>
                <span>{s.question.split("\n")[0].slice(0, 120)}</span>
                <span className="muted">{s.created_at.slice(0, 10)}</span>
              </button>
            </div>
            {open === s.id && (
              <div className="saved-body">
                {s.source && <p className="turn-source">From {s.source}</p>}
                {s.context && (
                  <details>
                    <summary>Source text</summary>
                    <pre>{s.context}</pre>
                  </details>
                )}
                {edit?.id === s.id ? (
                  <div className="edit-solution">
                    <label>
                      Question
                      <textarea value={edit.question} onChange={(e) => setEdit({ ...edit, question: e.target.value })} rows={3} />
                    </label>
                    <label>
                      Answer (Markdown)
                      <textarea value={edit.answer} onChange={(e) => setEdit({ ...edit, answer: e.target.value })} rows={12} />
                    </label>
                    <div className="actions">
                      <button className="primary" onClick={() => act(() => call("solutions.update", edit), "Saved.").then(() => setEdit(null))}>
                        Save changes
                      </button>
                      <button onClick={() => setEdit(null)}>Cancel</button>
                    </div>
                  </div>
                ) : (
                  <AnswerCard text={s.answer} streaming={false} />
                )}
                <div className="actions">
                  <span className="muted">{s.model}</span>
                  <button onClick={() => navigator.clipboard.writeText(s.answer)}>Copy</button>
                  <button onClick={() => setEdit({ id: s.id, question: s.question, answer: s.answer })}>Edit</button>
                  {confirming === s.id ? (
                    <>
                      <button className="danger" onClick={() => act(() => call("solutions.delete", { id: s.id }))}>
                        Delete permanently
                      </button>
                      <button onClick={() => setConfirming(null)}>Keep</button>
                    </>
                  ) : (
                    <button onClick={() => setConfirming(s.id)}>Delete</button>
                  )}
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
