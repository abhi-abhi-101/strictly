import { describe, it, expect } from "vitest";
import { decideTier } from "../../src/prove/tier.js";

describe("tier", () => {
  it("decides tier A, B or BLOCKED from the proof results", () => {
    expect(decideTier({ scopeOk: true, guard: "clean", strictOk: true, buildOk: true, emitOk: true, js: "IDENTICAL", dts: "IDENTICAL" })).toEqual({ tier: "A", reasons: [] });
    expect(decideTier({ scopeOk: true, guard: "clean", strictOk: true, buildOk: true, emitOk: true, js: "CHANGED", dts: "IDENTICAL" })).toEqual({ tier: "B", reasons: ["JavaScript output changed"] });
    expect(decideTier({ scopeOk: true, guard: "clean", strictOk: true, buildOk: true, emitOk: true, js: "IDENTICAL", dts: "CHANGED" })).toEqual({ tier: "B", reasons: ["declaration output changed"] });
    expect(decideTier({ scopeOk: true, guard: "B", strictOk: true, buildOk: true, emitOk: true, js: "IDENTICAL", dts: "IDENTICAL" })).toEqual({ tier: "B", reasons: ["guard caps the tier at B"] });
    expect(decideTier({ scopeOk: true, guard: "clean", strictOk: true, buildOk: true, emitOk: true, js: "CHANGED", dts: "CHANGED" })).toEqual({ tier: "B", reasons: ["JavaScript output changed", "declaration output changed"] });
    expect(decideTier({ scopeOk: false, guard: "clean", strictOk: true, buildOk: true, emitOk: true, js: "IDENTICAL", dts: "IDENTICAL" })).toEqual({ tier: "BLOCKED", reasons: ["scope violated"] });
    expect(decideTier({ scopeOk: true, guard: "BLOCKED", strictOk: true, buildOk: true, emitOk: true, js: "CHANGED", dts: "IDENTICAL" })).toEqual({ tier: "BLOCKED", reasons: ["guard blocked"] });
    expect(decideTier({ scopeOk: true, guard: "clean", strictOk: false, buildOk: true, emitOk: true, js: "IDENTICAL", dts: "IDENTICAL" })).toEqual({ tier: "BLOCKED", reasons: ["strict errors left"] });
    expect(decideTier({ scopeOk: true, guard: "clean", strictOk: true, buildOk: false, emitOk: true, js: "IDENTICAL", dts: "IDENTICAL" })).toEqual({ tier: "BLOCKED", reasons: ["build broken"] });
    expect(decideTier({ scopeOk: true, guard: "clean", strictOk: true, buildOk: true, emitOk: false, js: "IDENTICAL", dts: "IDENTICAL" })).toEqual({ tier: "BLOCKED", reasons: ["emit failed"] });
  });
});
