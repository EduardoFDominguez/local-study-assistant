import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { CouncilPanel, type CouncilState } from "../src/Council";
import { AnswerCard } from "../src/Answer";
import type { CouncilResult } from "../src/backend";

const base: CouncilResult = {
  experts: [
    { role: "Solver", answer: "**Answer:** 5", final: "5", note: "" },
    { role: "Independent Solver", answer: "**Answer:** 7", final: "7", note: "" },
    { role: "Final Judge", answer: "Step 2 of A is wrong.\n**Answer:** 7", final: "7", note: "" },
  ],
  checks: [
    { name: "Independent second solution", status: "ran", detail: "1 s" },
    { name: "SymPy comparison", status: "ran", detail: "5 ≠ 7" },
    { name: "Judge", status: "ran", detail: "1 s" },
  ],
  verdict: "7",
  agree: false,
  confidence: "Low",
  confidence_reason: "The two solutions disagreed.",
  comparison: { detail: "SymPy found the final answers differ (5 ≠ 7).", method: "sympy" },
  seconds: 2,
};

const done = (r: CouncilResult): CouncilState => ({ status: "done", stage: "judge", live: { solver2: "", judge: "" }, result: r });

describe("CouncilPanel", () => {
  it("shows a disagreement, the judge's answer and every check", () => {
    const { container } = render(<CouncilPanel state={done(base)} firstFinal="5" onStop={() => {}} />);
    const text = container.textContent ?? "";
    expect(text).toContain("The solvers disagree");
    expect(text).toContain("Confidence: Low");
    expect(text).toContain("Final Judge's answer");
    expect(container.querySelectorAll(".checks li")).toHaveLength(3);
    expect(container.querySelectorAll("details.expert")).toHaveLength(3);
  });

  it("never shows agreement when it could not be determined", () => {
    const r = { ...base, agree: null, confidence: "Low" as const, verdict: "x" };
    const text = render(<CouncilPanel state={done(r)} firstFinal="x" onStop={() => {}} />).container.textContent ?? "";
    expect(text).toContain("Agreement could not be determined");
    expect(text).not.toContain("agree.");
  });

  it("reports SymPy as not available instead of hiding it", () => {
    const r: CouncilResult = { ...base, agree: true, confidence: "Medium", checks: [{ name: "SymPy comparison", status: "unavailable", detail: "words" }] };
    const text = render(<CouncilPanel state={done(r)} firstFinal="5" onStop={() => {}} />).container.textContent ?? "";
    expect(text).toContain("SymPy comparison: not available");
    expect(text).not.toContain("Final Judge's answer");
  });
});

describe("step numbering", () => {
  it("keeps the real step number when a list restarts after a paragraph", () => {
    const text = "1. **First.** a\n\nSome text.\n\n2. **Second.** b\n\n**Answer:** 1";
    const { container } = render(<AnswerCard text={text} streaming={false} />);
    const numbers = [...container.querySelectorAll(".step-list > li")].map((li) => li.getAttribute("data-n"));
    expect(numbers).toEqual(["1", "2"]);
  });
});
