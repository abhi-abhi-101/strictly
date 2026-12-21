import { describe, it, expect } from "vitest";
import { cases } from "../prover-corpus/cases.js";
import { runCase } from "./corpus-runner.js";

describe("prover corpus, part 2", { timeout: 180000 }, () => {
  for (const c of cases.filter((_, i) => i % 3 === 1)) {
    it(c.name, () => {
      const got = runCase(c);
      expect(got.tier).toBe(c.tier);
      if (c.reasons) expect(got.reasons).toEqual(c.reasons);
      for (const r of c.reasonsInclude ?? []) expect(got.reasons).toContain(r);
    });
  }
});
