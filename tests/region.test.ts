import { describe, expect, it } from "vitest";
import { boxFrom, toImagePixels } from "../src/RegionSelect";

describe("region selection math", () => {
  it("builds a box from corners dragged in any direction", () => {
    expect(boxFrom({ x: 50, y: 40 }, { x: 10, y: 100 })).toEqual({ x: 10, y: 40, w: 40, h: 60 });
  });
  it("converts CSS pixels to image pixels at 125% scaling", () => {
    expect(toImagePixels({ x: 10, y: 20, w: 100, h: 50 }, 1.25, 1.25)).toEqual({ x: 13, y: 25, w: 125, h: 63 });
  });
});
