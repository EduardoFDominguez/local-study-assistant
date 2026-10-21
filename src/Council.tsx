import type { CouncilResult } from "./backend";
import { Answer, AnswerCard } from "./Answer";

export type CouncilState = {
  status: "running" | "done" | "error" | "cancelled";
  stage: "solver2" | "judge";
  live: { solver2: string; judge: string };
  result?: CouncilResult;
  error?: string;
};

const STATUS_LABEL = { ran: "ran", unavailable: "not available", skipped: "skipped", failed: "failed" };

export function agreementText(r: CouncilResult): string {
  if (r.agree === true) return "The two solvers agree";
  if (r.agree === false) return "The solvers disagree";
  return "Agreement could not be determined";
}

/** The Double-check panel: progress while it runs, then agreement, confidence, checks and each expert. */
export function CouncilPanel({ state, firstFinal, onStop }: { state: CouncilState; firstFinal: string | null; onStop: () => void }) {
  if (state.status === "running") {
    const text = state.stage === "judge" ? state.live.judge : state.live.solver2;
    return (
      <section className="council">
        <header className="council-head">
          <span>AI Council</span>
          <button className="chip" onClick={onStop}>
            Stop
          </button>
        </header>
        <ol className="council-progress">
          <li className="done">Solver: answer above</li>
          <li className={state.stage === "solver2" ? "active" : "done"}>Independent Solver: solving again without seeing the first answer…</li>
          <li className={state.stage === "judge" ? "active" : ""}>SymPy comparison, then a Final Judge only if they disagree</li>
        </ol>
        {text && (
          <details className="council-live">
            <summary>Live output</summary>
            <Answer text={text} />
          </details>
        )}
      </section>
    );
  }
  if (state.status !== "done" || !state.result) {
    return (
      <section className="council">
        <header className="council-head">
          <span>AI Council</span>
        </header>
        <p className={state.status === "error" ? "error-text" : "muted"}>{state.status === "cancelled" ? "Double-check stopped." : state.error}</p>
      </section>
    );
  }
  const r = state.result;
  const changed = r.verdict && firstFinal && r.agree !== true;
  return (
    <section className="council">
      <header className="council-head">
        <span>AI Council</span>
        <span className={`confidence ${r.confidence.toLowerCase()}`}>Confidence: {r.confidence}</span>
      </header>
      <p className={`agreement ${r.agree === true ? "yes" : r.agree === false ? "no" : "unknown"}`}>
        {r.agree === true ? "✓ " : r.agree === false ? "✕ " : "? "}
        {agreementText(r)}. {r.comparison.detail}
      </p>
      <p className="muted">{r.confidence_reason}</p>
      {changed && (
        <div className="final-answer judge-verdict">
          <div className="card-label final">Final Judge's answer</div>
          <Answer text={r.verdict!} />
        </div>
      )}
      <ul className="checks">
        {r.checks.map((c) => (
          <li key={c.name} className={`check-${c.status}`}>
            <strong>{c.name}</strong>: {STATUS_LABEL[c.status]}. <span className="muted">{c.detail}</span>
          </li>
        ))}
      </ul>
      {r.experts.map((e) => (
        <details key={e.role} className="expert">
          <summary>
            <strong>{e.role}</strong> <span className="muted">· final: {e.final ?? "none given"}</span>
          </summary>
          <p className="muted">{e.note}</p>
          <AnswerCard text={e.answer} streaming={false} />
        </details>
      ))}
      <p className="muted small">Took {r.seconds} s. Each expert is the same local model run separately; agreement is reported only when a comparison found it.</p>
    </section>
  );
}
