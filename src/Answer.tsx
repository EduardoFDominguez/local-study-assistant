import { Children, cloneElement, isValidElement, type ReactElement, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";

// Models often write \( \) and \[ \]; remark-math only understands $ and $$.
// shortcut: also rewrites inside code blocks; fine until answers show LaTeX source as code.
export function normalizeMath(text: string): string {
  return text
    .replace(/\\\[([\s\S]*?)\\\]/g, (_, m: string) => `$$${m}$$`)
    .replace(/\\\(([\s\S]*?)\\\)/g, (_, m: string) => `$${m}$`);
}

const ANSWER_LINE = /^\s*(?:\*\*|__)?\s*(?:final\s+)?answer\s*(?:\*\*|__)?\s*:\s*(?:\*\*|__)?\s*/i;

/** Split a solution into its final answer (the last "Answer:" line to the end) and the explanation before it. */
export function splitAnswer(text: string): { final: string | null; explanation: string } {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i].match(ANSWER_LINE);
    if (!m) continue;
    const final = [lines[i].slice(m[0].length), ...lines.slice(i + 1)].join("\n").trim();
    if (!final) break;
    return { final, explanation: lines.slice(0, i).join("\n").replace(/\n\s*(---|\*\*\*)\s*$/, "").trim() };
  }
  return { final: null, explanation: text };
}

/** Final answer first, then the step-by-step explanation (collapsible). */
export function AnswerCard({ text, streaming }: { text: string; streaming: boolean }) {
  if (streaming) {
    return (
      <div className="explanation live">
        <div className="card-label">Working it out…</div>
        <Answer text={text} />
      </div>
    );
  }
  const { final, explanation } = splitAnswer(text);
  if (!final) return <Answer text={text} />;
  return (
    <>
      <div className="final-answer">
        <div className="card-label final">Final Answer</div>
        <Answer text={final} />
      </div>
      {explanation && (
        <details className="explanation" open>
          <summary className="card-label explain">Explanation</summary>
          <div className="steps">
            <Answer text={explanation} steps />
          </div>
        </details>
      )}
    </>
  );
}

// Numbered steps get their real number (a list may restart at "start") for the circle drawn in CSS.
const stepComponents = {
  ol: ({ start, children }: { start?: number; children?: ReactNode }) => (
    <ol className="step-list">
      {Children.toArray(children)
        .filter(isValidElement)
        .map((child, i) => cloneElement(child as ReactElement<{ "data-n"?: number }>, { "data-n": (start ?? 1) + i }))}
    </ol>
  ),
  li: ({ children, ...rest }: { children?: ReactNode; "data-n"?: number }) => <li data-n={rest["data-n"]}>{children}</li>,
};

export function Answer({ text, steps = false }: { text: string; steps?: boolean }) {
  return (
    <div className="markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex]}
        // Model output is untrusted: links are shown as text, never navigated to.
        components={{ a: ({ children }) => <span className="link-text">{children}</span>, img: () => null, ...(steps ? stepComponents : {}) }}
      >
        {normalizeMath(text)}
      </ReactMarkdown>
    </div>
  );
}
