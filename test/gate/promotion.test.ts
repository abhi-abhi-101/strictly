import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { decide, receiptsFor, openPromotionLedger, chooseAction } from "../../src/gate/promotion.js";
import type { Lock, Verdict } from "../../src/gate/promotion.js";

const sha = "c".repeat(40);
const pass: Lock = { passed: true, detail: "ok" };
const fail: Lock = { passed: false, detail: "coverage 61 < 80" };
const promoted: Verdict = { decision: "promote", reasonCodes: [] };

describe("promotion", () => {
  it("promotes a head when both checks passed", () => {
    expect(decide("item-1", sha, { ciProof: pass, sonarGate: pass }).decision).toBe("promote");
  });

  it("rejects a head when the SonarQube gate failed", () => {
    expect(decide("item-1", sha, { ciProof: pass, sonarGate: fail }).decision).toBe("reject");
  });

  it("asks a person when there is no evidence at all", () => {
    expect(decide("item-1", sha, { ciProof: undefined, sonarGate: undefined }).decision).toBe("needs_human");
  });

  it("makes one receipt per piece of evidence", () => {
    expect(receiptsFor("item-1", sha, { ciProof: pass, sonarGate: pass }).length).toBe(2);
    expect(receiptsFor("item-1", sha, { ciProof: pass, sonarGate: undefined }).length).toBe(1);
    expect(receiptsFor("item-1", sha, { ciProof: undefined, sonarGate: undefined }).length).toBe(0);
  });

  it("records every decision in a hash-chained ledger file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-promotion-"));
    try {
      const file = path.join(dir, "sub", "ledger.jsonl");
      const ledger = openPromotionLedger(file);
      decide("item-1", sha, { ciProof: pass, sonarGate: pass }, ledger);
      decide("item-2", sha, { ciProof: pass, sonarGate: fail }, ledger);
      expect(ledger.size()).toBe(2);
      expect(ledger.verifyChain().valid).toBe(true);
      const lines = fs.readFileSync(file, "utf8").split("\n").filter((line) => line.length > 0);
      expect(lines).toHaveLength(2);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("merges a promoted tier A change while merges are left", () => {
    expect(chooseAction({ tier: "A", verdict: promoted, provenanceOk: true, mergesSoFar: 0, maxMerges: 20 })).toEqual({ action: "merge", reasons: ["promoted on independent receipts"] });
  });

  it("hands a change to a person once the merge cap is reached", () => {
    expect(chooseAction({ tier: "A", verdict: promoted, provenanceOk: true, mergesSoFar: 20, maxMerges: 20 })).toEqual({ action: "needs-human", reasons: ["the night's merge cap is reached"] });
  });

  it("gives the kernel's reasons when a change was not promoted", () => {
    expect(chooseAction({ tier: "A", verdict: { decision: "reject", reasonCodes: ["failed_receipt"] }, provenanceOk: true, mergesSoFar: 0, maxMerges: 20 })).toEqual({ action: "needs-human", reasons: ["the promotion kernel said reject (failed_receipt)"] });
  });

  it("hands a tier B change to a person even when it was promoted", () => {
    expect(chooseAction({ tier: "B", verdict: promoted, provenanceOk: true, mergesSoFar: 0, maxMerges: 20 })).toEqual({ action: "needs-human", reasons: ["tier B needs review"] });
  });

  it("leaves the kernel's verdict out of a tier B hand-over", () => {
    const rejected = { decision: "reject", reasonCodes: ["failed_receipt"] };
    expect(chooseAction({ tier: "B", verdict: rejected, provenanceOk: true, mergesSoFar: 0, maxMerges: 20 })).toEqual({
      action: "needs-human",
      reasons: ["tier B needs review"],
    });
  });

  it("hands a change to a person when the head is not the tree Tirion left", () => {
    expect(chooseAction({ tier: "A", verdict: promoted, provenanceOk: false, mergesSoFar: 0, maxMerges: 20 })).toEqual({ action: "needs-human", reasons: ["the head is not the tree Tirion left"] });
  });

  it("files an issue for a blocked change", () => {
    expect(chooseAction({ tier: "BLOCKED", verdict: promoted, provenanceOk: true, mergesSoFar: 0, maxMerges: 20 })).toEqual({ action: "issue", reasons: ["tier BLOCKED"] });
  });
});
