import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { AnswerCard, splitAnswer } from "../src/Answer";

describe("splitAnswer", () => {
  it("takes the last Answer line to the end as the final answer", () => {
    const r = splitAnswer("1. Add 7.\n2. Divide by 3.\n\n**Answer:** $x = 6$");
    expect(r.final).toBe("$x = 6$");
    expect(r.explanation).toBe("1. Add 7.\n2. Divide by 3.");
  });
  it("keeps a multi-line final answer", () => {
    const r = splitAnswer("Steps…\n\n---\n**Answer:** Problem 1 is 12.\n\nProblem 2 is x + 3.");
    expect(r.final).toBe("Problem 1 is 12.\n\nProblem 2 is x + 3.");
    expect(r.explanation).toBe("Steps…");
  });
  it("accepts other spellings", () => {
    expect(splitAnswer("work\nFinal answer: C").final).toBe("C");
    expect(splitAnswer("work\n**Answer**: 80 km/h").final).toBe("80 km/h");
  });
  it("uses the last Answer line, and returns null when there is none", () => {
    expect(splitAnswer("The answer: maybe\nmore\nAnswer: 5").final).toBe("5");
    expect(splitAnswer("No conclusion here.").final).toBeNull();
    expect(splitAnswer("Answer:   ").final).toBeNull();
  });
});

describe("AnswerCard", () => {
  it("shows the final answer before the explanation", () => {
    const { container } = render(<AnswerCard text={"1. Step one.\n\n**Answer:** 42"} streaming={false} />);
    const text = container.textContent ?? "";
    expect(text.indexOf("42")).toBeLessThan(text.indexOf("Step one"));
    expect(container.querySelector(".final-answer")).not.toBeNull();
  });
  it("shows the raw text while streaming", () => {
    const { container } = render(<AnswerCard text={"1. Step one."} streaming />);
    expect(container.querySelector(".final-answer")).toBeNull();
  });
});
