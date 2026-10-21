import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { Answer, normalizeMath } from "../src/Answer";
import { describeRun } from "../src/Solve";

describe("normalizeMath", () => {
  it("converts LaTeX bracket delimiters to dollar delimiters", () => {
    expect(normalizeMath("so \\(x^2\\) and \\[\\int f\\]")).toBe("so $x^2$ and $$\\int f$$");
  });
  it("leaves dollar math alone", () => {
    expect(normalizeMath("$a+b$")).toBe("$a+b$");
  });
});

describe("Answer", () => {
  it("renders math with KaTeX", () => {
    const { container } = render(<Answer text={"**Answer:** $x = 6$"} />);
    expect(container.querySelector(".katex")).not.toBeNull();
  });
  it("never renders model links, images or raw HTML as live elements", () => {
    const { container } = render(<Answer text={'[click](https://evil.example) ![x](https://evil.example/a.png) <script>alert(1)</script><img src=x onerror=alert(1)>'} />);
    expect(container.querySelector("a")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
    expect(container.textContent).toContain("click");
  });
});

describe("describeRun", () => {
  const base = { answer: "", model: "m", seconds: 9, first_token_seconds: 1, tokens: 10, tokens_per_second: 4, done_reason: "stop" };
  it("says CPU only when nothing is on the GPU", () => {
    expect(describeRun({ ...base, gpu_share: 0 })).toBe("m · 9 s · 4 tokens/s · CPU only");
  });
  it("reports the GPU share", () => {
    expect(describeRun({ ...base, gpu_share: 0.75 })).toContain("75% on GPU");
  });
});
