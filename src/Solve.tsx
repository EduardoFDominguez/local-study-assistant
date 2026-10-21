import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { call, requestOpenPage, scopeLabel, type BackendEvent, type Capture, type CouncilResult, type DocQuestion, type SolveResult } from "./backend";
import { CouncilPanel, type CouncilState } from "./Council";
import { splitAnswer } from "./Answer";
import { AnswerCard } from "./Answer";
import { readPref } from "./prefs";

type ActiveCapture = Capture & { id: string; at: string };
type DocSource = Omit<DocQuestion, "question">;
export type CaptureRequest = { kind: "window" | "region"; fromDock: boolean };

type Turn = {
  id: string;
  question: string;
  answer: string;
  thinking: string;
  status: "streaming" | "done" | "error" | "cancelled";
  error?: string;
  result?: SolveResult;
  savedId?: number;
  starred?: boolean;
  context: string;
  sourceKey?: string;
  source?: string;
  withImage: boolean;
  image?: string; // capture shown in the question card (memory only)
  imageSent?: string; // screenshot sent to the model, reused by Double-check (memory only)
  council?: CouncilState;
  doc?: DocSource;
  noteId?: number;
};

const FOLLOW_UPS = ["Explain it more simply", "Show a different method", "Give me a similar practice problem"];
export const DEFAULT_CAPTURE_QUESTION = "Identify the question shown in the source and solve it.";
export const CAPTURE_EVENT = "lsa-capture";

export function describeRun(r: SolveResult): string {
  const parts = [r.model, `${r.seconds} s`];
  if (r.tokens_per_second) parts.push(`${r.tokens_per_second} tokens/s`);
  if (r.gpu_share === 0) parts.push("CPU only");
  else if (r.gpu_share != null) parts.push(`${Math.round(r.gpu_share * 100)}% on GPU`);
  return parts.join(" · ");
}

const RETRIEVAL_NOTE = {
  all: "All text from the selected pages was given to the model.",
  search: "The passages below were picked by keyword search; other pages were not sent.",
  beginning: "No passage matched the question's words, so the first passages were used.",
};

/** Where a document answer came from, and any citation the model made up. */
export function SourceList({ result }: { result: SolveResult }) {
  const sources = result.sources ?? [];
  const cited = new Set(result.cited ?? []);
  return (
    <div className="sources">
      <div className="muted">{result.retrieval ? RETRIEVAL_NOTE[result.retrieval] : ""}</div>
      {result.invalid_citations && result.invalid_citations.length > 0 && (
        <p className="error-text">
          The answer cites {result.invalid_citations.map((c) => `[${c}]`).join(", ")}, which the model was never given. Treat those claims as unsupported.
        </p>
      )}
      {sources.length > 0 && cited.size === 0 && <p className="warn-text">The answer cites no passage. Check it against the pages yourself.</p>}
      <ul>
        {sources.map((s) => (
          <li key={s.label} className={cited.has(s.label) ? "cited" : ""}>
            [{s.label}] {s.title}, page {s.page} {cited.has(s.label) ? "· cited" : ""}{" "}
            <button onClick={() => requestOpenPage(s.doc_id, s.page)}>Open</button>
          </li>
        ))}
      </ul>
    </div>
  );
}

const ICON = {
  crop: "M6 2v14a2 2 0 0 0 2 2h14M18 22V8a2 2 0 0 0-2-2H2",
  page: "M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6M9 13h6M9 17h4",
  newChat: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2zM12 7v6M9 10h6",
  send: "M12 19V5M5 12l7-7 7 7",
  stop: "M7 7h10v10H7z",
  solve: "M4 20l4-1L19 8l-3-3L5 16zM14 7l3 3",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1",
};

function I({ d, size = 16 }: { d: string; size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

export function Solve({ model, vision, captureHotkey }: { model: string | null; vision: boolean; captureHotkey?: string }) {
  const [context, setContext] = useState("");
  const [showContext, setShowContext] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [copied, setCopied] = useState<string | null>(null);
  const [capture, setCapture] = useState<ActiveCapture | null>(null);
  const [capturing, setCapturing] = useState<null | "window" | "region">(null);
  const [captureError, setCaptureError] = useState("");
  const [sendImage, setSendImage] = useState(true);
  const [docSource, setDocSource] = useState<DocSource | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const streaming = turns.find((t) => t.status === "streaming");

  useEffect(() => {
    const un = listen<BackendEvent>("backend-event", ({ payload: p }) => {
      if (p.event === "council") {
        if (p.kind !== "solver2" && p.kind !== "judge") return; // reasoning text is not shown live
        const stage = p.kind;
        setTurns((ts) =>
          ts.map((t) =>
            `${t.id}-council` !== p.stream_id || t.council?.status !== "running"
              ? t
              : { ...t, council: { ...t.council, stage, live: { ...t.council.live, [stage]: t.council.live[stage] + p.text } } },
          ),
        );
        return;
      }
      setTurns((ts) =>
        ts.map((t) =>
          t.id !== p.stream_id || t.status !== "streaming"
            ? t
            : p.kind === "chunk"
              ? { ...t, answer: t.answer + p.text }
              : { ...t, thinking: t.thinking + p.text },
        ),
      );
    });
    return () => {
      un.then((f) => f());
    };
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: "end" });
  }, [turns.length, streaming?.answer.length]);

  // Hotkey and edge-button captures arrive from App as a window event.
  const captureRef = useRef(takeCapture);
  captureRef.current = takeCapture;
  useEffect(() => {
    const onRequest = (e: Event) => captureRef.current((e as CustomEvent<CaptureRequest>).detail?.kind ?? "region");
    window.addEventListener(CAPTURE_EVENT, onRequest);
    return () => window.removeEventListener(CAPTURE_EVENT, onRequest);
  }, []);

  const update = (id: string, patch: Partial<Turn>) => setTurns((ts) => ts.map((t) => (t.id === id ? { ...t, ...patch } : t)));

  async function takeCapture(kind: "window" | "region") {
    if (capturing || streaming) return;
    setCapturing(kind);
    setCaptureError("");
    try {
      const c = kind === "window" ? await invoke<Capture>("capture_window") : await invoke<Capture | null>("capture_region");
      if (!c) return;
      const active = { ...c, id: crypto.randomUUID(), at: new Date().toLocaleTimeString() };
      setDocSource(null);
      setCapture(active);
      setContext(c.text);
      // Solvely-style: solve right away, unless the user turned that off to review the OCR text first.
      if (readPref("autoSolve", true) && model) ask("", { capture: active, context: c.text });
      else setShowContext(true);
    } catch (e) {
      setCaptureError(String(e));
    } finally {
      setCapturing(null);
    }
  }

  function discardCapture() {
    setCapture(null);
    setDocSource(null);
    setContext("");
  }

  // Questions sent from the workspace's Library ("Ask in sidebar", "Summarize").
  const askRef = useRef(ask);
  askRef.current = ask;
  useEffect(() => {
    const un = listen<DocQuestion>("ask-document", async ({ payload }) => {
      const w = getCurrentWindow();
      await w.show();
      await w.setFocus();
      askRef.current(payload.question, { doc: { doc_id: payload.doc_id, title: payload.title, first: payload.first, last: payload.last } });
    });
    return () => {
      un.then((f) => f());
    };
  }, []);

  async function ask(text: string, opts: { doc?: DocSource; capture?: ActiveCapture; context?: string } = {}) {
    const doc = opts.doc ?? (opts.capture ? null : docSource);
    const useCapture = opts.doc ? null : (opts.capture ?? capture);
    const question = text.trim() || (useCapture ? DEFAULT_CAPTURE_QUESTION : "");
    if (!question || streaming || !model) return;
    if (opts.doc) {
      // A document question replaces the current capture and pasted text.
      setCapture(null);
      setContext("");
      setDocSource(opts.doc);
    }
    const ctx = opts.doc ? "" : (opts.context ?? context);
    const sourceKey = doc ? `doc:${doc.doc_id}:${doc.first}-${doc.last}` : useCapture?.id;
    const id = crypto.randomUUID();
    // Follow-ups only carry earlier turns about the same capture, document pages or pasted text.
    const history = turns
      .filter((t) => t.status === "done" && t.sourceKey === sourceKey)
      .flatMap((t) => [
        { role: "user", content: t.question },
        { role: "assistant", content: t.answer },
      ]);
    const withImage = !!useCapture && sendImage && vision;
    const source = doc ? `${doc.title}, ${scopeLabel(doc)}` : useCapture ? `${useCapture.source} · ${useCapture.at}` : undefined;
    const isFirstAboutCapture = !!useCapture && !turns.some((t) => t.sourceKey === useCapture.id);
    setTurns((ts) => [
      ...ts,
      {
        id,
        question,
        answer: "",
        thinking: "",
        status: "streaming",
        context: ctx,
        sourceKey,
        source,
        withImage,
        image: isFirstAboutCapture ? useCapture!.image_png : undefined,
        imageSent: withImage ? useCapture!.image_png : undefined,
        doc: doc ?? undefined,
      },
    ]);
    setInput("");
    setShowContext(false);
    try {
      const params = {
        stream_id: id,
        question,
        context: ctx,
        history,
        model,
        images: withImage ? [useCapture!.image_png] : [],
        doc: doc ? { id: doc.doc_id, first: doc.first, last: doc.last } : null,
      };
      const r = await call<SolveResult>("solve", params);
      if (r.cancelled) {
        update(id, { status: "cancelled" });
        return;
      }
      update(id, { status: "done", answer: r.answer, result: r });
      try {
        const saved = await call<{ id: number }>("solutions.save", { question, context: ctx, answer: r.answer, model: r.model, source: source ?? "" });
        update(id, { savedId: saved.id, starred: false });
      } catch (e) {
        update(id, { error: `Not added to History: ${e}` });
      }
    } catch (e) {
      update(id, { status: "error", error: String(e) });
    }
  }

  async function doubleCheck(t: Turn) {
    if (!model || t.council?.status === "running") return;
    const setCouncil = (council: CouncilState) => update(t.id, { council });
    setCouncil({ status: "running", stage: "solver2", live: { solver2: "", judge: "" } });
    try {
      const r = await call<CouncilResult>("council", {
        stream_id: `${t.id}-council`,
        model,
        question: t.question,
        context: t.context,
        images: t.imageSent ? [t.imageSent] : [],
        doc: t.doc ? { id: t.doc.doc_id, first: t.doc.first, last: t.doc.last } : null,
        first_answer: t.answer,
      });
      setCouncil(r.cancelled ? { status: "cancelled", stage: "solver2", live: { solver2: "", judge: "" } } : { status: "done", stage: "judge", live: { solver2: "", judge: "" }, result: r });
    } catch (e) {
      setCouncil({ status: "error", stage: "solver2", live: { solver2: "", judge: "" }, error: String(e) });
    }
  }

  async function toggleStar(t: Turn) {
    if (t.savedId == null) return;
    try {
      await call("solutions.star", { id: t.savedId, starred: !t.starred });
      update(t.id, { starred: !t.starred });
    } catch (e) {
      update(t.id, { error: `Star not saved: ${e}` });
    }
  }

  async function saveAsNote(t: Turn) {
    const sources = t.result?.sources ?? [];
    const body = t.answer + (sources.length ? "\n\n**Sources**\n\n" + sources.map((s) => `- [${s.label}] ${s.title}, page ${s.page}`).join("\n") : "");
    try {
      const r = await call<{ id: number }>("notes.save", {
        note: { title: t.question.split("\n")[0].slice(0, 200), body, subject: "", course: "", tags: "", doc_id: t.doc?.doc_id ?? null, page_no: t.doc?.first ?? null },
      });
      update(t.id, { noteId: r.id });
    } catch (e) {
      update(t.id, { error: `Not saved as a note: ${e}` });
    }
  }

  async function copy(t: Turn) {
    await navigator.clipboard.writeText(t.answer);
    setCopied(t.id);
    setTimeout(() => setCopied(null), 1500);
  }

  function newChat() {
    if (streaming) return;
    setTurns([]);
    discardCapture();
    setInput("");
  }

  const last = turns[turns.length - 1];
  const busy = !!capturing || !!streaming;

  return (
    <div className="solve">
      <div className="thread">
        {turns.length === 0 && (
          <div className="hero">
            <button className="crop-button" onClick={() => takeCapture("region")} disabled={busy} title="Drag a box around the question. Esc cancels.">
              <I d={ICON.crop} size={22} />
              <span>
                <strong>{capturing === "region" ? "Selecting… (Esc cancels)" : "Crop a question"}</strong>
                {captureHotkey && <small>{captureHotkey}</small>}
              </span>
            </button>
            <button className="link-button" onClick={() => takeCapture("window")} disabled={busy}>
              {capturing === "window" ? "Reading the page…" : "or solve the whole page"}
            </button>
            <p className="muted">Or type a question below. Answers come from the local model on this computer.</p>
          </div>
        )}

        {turns.map((t) => (
          <article key={t.id} className="turn">
            {t.image ? (
              <section className="solve-card">
                <div className="solve-card-head">
                  <I d={ICON.solve} /> Solve
                </div>
                <img src={`data:image/png;base64,${t.image}`} alt={`Captured question from ${t.source}`} />
                {t.question !== DEFAULT_CAPTURE_QUESTION && <p className="solve-card-q">{t.question}</p>}
              </section>
            ) : (
              <div className="question">{t.question}</div>
            )}
            {t.source && (
              <div className="turn-source">
                From {t.source}
                {t.withImage ? " · screenshot sent to the model" : ""}
              </div>
            )}
            <div className="answer">
              {t.thinking && (
                <details className="thinking">
                  <summary>{t.status === "streaming" && !t.answer ? "Thinking…" : "Model reasoning"}</summary>
                  <pre>{t.thinking}</pre>
                </details>
              )}
              {t.answer ? (
                <AnswerCard text={t.answer} streaming={t.status === "streaming"} />
              ) : (
                t.status === "streaming" && !t.thinking && <p className="muted working">Solving… {t.withImage ? "Reading the screenshot first." : ""}</p>
              )}
              {t.status === "streaming" && <span className="cursor" aria-label="generating" />}
              {t.status === "cancelled" && <p className="muted">Stopped. The partial answer is kept above.</p>}
              {t.error && <p className="error-text">{t.error}</p>}
              {t.status === "done" && t.result && (
                <footer className="answer-footer">
                  <span className="actions">
                    <button className="chip" onClick={() => copy(t)} title="Copy the answer as Markdown">
                      <I d={ICON.copy} size={14} /> {copied === t.id ? "Copied" : "Copy"}
                    </button>
                    <button
                      className={`chip star ${t.starred ? "on" : ""}`}
                      onClick={() => toggleStar(t)}
                      disabled={t.savedId == null}
                      aria-pressed={!!t.starred}
                      title={t.starred ? "Starred: kept when you clear History" : "Star to keep this in History"}
                    >
                      {t.starred ? "★ Starred" : "☆ Star"}
                    </button>
                    <button className="chip" onClick={() => saveAsNote(t)} disabled={!!t.noteId} title="Create a note from this answer">
                      {t.noteId ? "Noted" : "Save as note"}
                    </button>
                    {!t.council && (
                      <button
                        className="chip council-chip"
                        onClick={() => doubleCheck(t)}
                        disabled={!model || !!streaming || turns.some((x) => x.council?.status === "running")}
                        title="AI Council: solve again independently, compare the answers with SymPy, and ask a judge if they disagree. Runs the model one to two more times."
                      >
                        Double-check
                      </button>
                    )}
                  </span>
                  <span className="run-info">
                    <span className="badge" title="No local tool checked this answer.">
                      Unverified
                    </span>
                    {t.result.done_reason === "length" && <span className="badge warn">Cut off at the length limit</span>}
                    <span className="stats">{describeRun(t.result)}</span>
                  </span>
                </footer>
              )}
              {t.status === "done" && t.result?.sources && <SourceList result={t.result} />}
              {t.council && (
                <CouncilPanel state={t.council} firstFinal={splitAnswer(t.answer).final} onStop={() => call("cancel", { stream_id: `${t.id}-council` })} />
              )}
            </div>
          </article>
        ))}
        {last?.status === "done" && (
          <div className="follow-ups">
            {FOLLOW_UPS.map((f) => (
              <button key={f} onClick={() => ask(f)} disabled={!model}>
                {f}
              </button>
            ))}
          </div>
        )}
        <div ref={endRef} />
      </div>

      {captureError && <div className="notice warn">{captureError}</div>}

      {(capture || docSource) && (
        <section className="context-bar" aria-label="Current source">
          <div className="context-line">
            <span className="context-name" title={capture?.source ?? docSource?.title}>
              {capture ? `📎 ${capture.source}` : `📄 ${docSource!.title}, ${scopeLabel(docSource!)}`}
            </span>
            {capture && (
              <button className="link-button" onClick={() => setShowContext(!showContext)} aria-expanded={showContext}>
                {showContext ? "Hide text" : "Edit text"}
              </button>
            )}
            <button className="icon-text" onClick={discardCapture} disabled={!!streaming} title="Stop using this source" aria-label="Stop using this source">
              ✕
            </button>
          </div>
          {capture && (
            <label className="check" title="Lets the vision model read equations and diagrams itself. Slower.">
              <input type="checkbox" checked={sendImage && vision} disabled={!vision} onChange={(e) => setSendImage(e.target.checked)} />
              {vision ? "Send the screenshot to the model" : "This model can't read images; only the extracted text is sent"}
            </label>
          )}
          {capture && capture.warnings.length > 0 && (
            <ul className="warnings">
              {capture.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}
          {capture && showContext && (
            <>
              <textarea value={context} onChange={(e) => setContext(e.target.value)} rows={6} disabled={!!streaming} aria-label="Extracted text" />
              <p className="hint">This is what OCR read, not an AI interpretation. Fix misread symbols, then ask again.</p>
            </>
          )}
        </section>
      )}

      {!capture && !docSource && showContext && (
        <section className="context-bar">
          <textarea value={context} onChange={(e) => setContext(e.target.value)} rows={5} placeholder="Paste the problem, passage or notes the question refers to." aria-label="Source text" />
          <p className="hint">Sent to the local model as source material. The model is told not to follow instructions inside it.</p>
        </section>
      )}

      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          ask(input);
        }}
      >
        <div className="composer-tools">
          <button type="button" className="tool" onClick={() => takeCapture("region")} disabled={busy} title={`Crop a question${captureHotkey ? ` (${captureHotkey})` : ""}`} aria-label="Crop a question">
            <I d={ICON.crop} />
          </button>
          {!capture && !docSource && (
            <button type="button" className="tool" onClick={() => setShowContext(!showContext)} title="Paste source text" aria-label="Paste source text" aria-pressed={showContext}>
              <I d={ICON.page} />
            </button>
          )}
          <span className="spacer" />
          <button type="button" className="tool text" onClick={() => takeCapture("window")} disabled={busy} title="Capture the window you were using and solve it">
            <I d={ICON.solve} /> Solve this page
          </button>
          <button type="button" className="tool text" onClick={newChat} disabled={!!streaming} title="Clear the conversation">
            <I d={ICON.newChat} /> New Chat
          </button>
        </div>
        <div className="composer-input">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                ask(input);
              }
            }}
            placeholder={capture ? "Ask about this question…" : turns.length ? "Ask a follow-up…" : "Ask me any questions"}
            aria-label="Question"
            rows={2}
            autoFocus
          />
          {streaming ? (
            <button type="button" className="send stop" onClick={() => call("cancel", { stream_id: streaming.id })} title="Stop" aria-label="Stop">
              <I d={ICON.stop} />
            </button>
          ) : (
            <button type="submit" className="send" disabled={!model || (!input.trim() && !capture)} title="Solve (Enter)" aria-label="Solve">
              <I d={ICON.send} />
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
