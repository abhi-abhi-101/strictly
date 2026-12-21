import { describe, it, expect } from "vitest";
import { compareEmits, type EmitOutput } from "../../src/prove/emit-proof.js";

describe("compareEmits", () => {
  it("counts a file that exists on one side only as changed, even when it is empty", () => {
    const base: EmitOutput = { files: new Map([["dist/a.js", ""]]), markers: new Map([["dist/a.js", {}]]), skipped: false, diagnostics: [] };
    const head: EmitOutput = { files: new Map(), markers: new Map(), skipped: false, diagnostics: [] };
    const res = compareEmits(base, head, "js");
    expect(res.result).toBe("CHANGED");
    expect(res.files).toEqual(["dist/a.js"]);
  });
});
