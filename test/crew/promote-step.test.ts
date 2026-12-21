import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { WorkItem } from "../../src/types.js";
import type { Locks, Verdict } from "../../src/gate/promotion.js";
import type { PromoteInput, PromoteResult } from "../../src/gate/promote.js";
import type { GateOutput } from "../../src/crew/gate-step.js";
import type { AppendInput } from "../../src/log/runlog.js";
import type { StepContext } from "../../src/crew/item-steps.js";
import { newItemState, saveItemState, recordStep, readItemState } from "../../src/crew/state.js";
import { locksOf, promoteStep, promoteSummary, type PromoteStepDeps } from "../../src/crew/promote-step.js";

const now = new Date("2026-01-05T21:00:00.000Z");
const base = "a".repeat(40);
const tree = "b".repeat(40);
const head = "c".repeat(40);
const item: WorkItem = {
  id: "ratchet:noImplicitAny:lib/a.ts",
  job: "ratchet",
  flag: "noImplicitAny",
  path: "lib/a.ts",
  strictErrors: { TS7006: 2 },
  shortcuts: [],
  sonarIssues: [],
};
const passedGate: GateOutput = {
  tier: "A",
  pr: { number: 100, url: "https://github.test/pull/100", headSha: head, branch: "strictly/b" },
  tree,
  checks: [
    { name: "build-test", conclusion: "success" },
    { name: "strictly-proof", conclusion: "success" },
  ],
  checksStatus: "passed",
  sonar: { status: "OK", failed: [] },
  repairRounds: 0,
  sessions: ["sess_1"],
  findings: [],
  reasons: [],
};
const promote: Verdict = { decision: "promote", reasonCodes: [] };

type Decision = { itemId: string; headSha: string; locks: Locks };

function fakes(
  verdict: Verdict,
  result: PromoteResult,
  treeAtHead: string = tree
): { deps: PromoteStepDeps; decided: Decision[]; promoted: PromoteInput[] } {
  const decided: Decision[] = [];
  const promoted: PromoteInput[] = [];
  const deps: PromoteStepDeps = {
    decide: (itemId, headSha, locks) => {
      decided.push({ itemId, headSha, locks });
      return verdict;
    },
    headTree: async () => treeAtHead,
    mergesSoFar: () => 0,
    maxMerges: 20,
    proofCheck: "strictly-proof",
    promote: async (input) => {
      promoted.push(input);
      return result;
    },
  };
  return { deps, decided, promoted };
}

describe("promote step", () => {
  let stateDir: string;
  let logs: AppendInput[];
  let ctx: StepContext;

  beforeEach(() => {
    stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-promote-step-"));
    logs = [];
    ctx = {
      night: "2026-01-05",
      stateDir,
      now: () => now,
      log: (entry) => {
        logs.push(entry);
      },
    };
  });

  afterEach(() => {
    fs.rmSync(stateDir, { recursive: true, force: true });
  });

  function saveUpTo(gate: GateOutput): void {
    let state = saveItemState(stateDir, newItemState("2026-01-05", item, 1, now), now);
    state = recordStep(stateDir, state, "survey", { baseSha: base, item }, now);
    recordStep(stateDir, state, "gate", gate, now);
  }

  function finished(): { status: string | undefined; reason: string | undefined } {
    const state = readItemState(stateDir, item.id);
    return { status: state?.status, reason: state?.reason };
  }

  function kernelLog(): string | undefined {
    return logs.find((entry) => entry.type === "promotion.decision")?.text;
  }

  it("merges a tier A change when both locks pass and the head is Tirion's tree", async () => {
    saveUpTo(passedGate);
    const { deps, decided, promoted } = fakes(
      promote,
      { status: "merged", prNumber: 100, mergeSha: "m".repeat(40) }
    );
    const result = await promoteStep(ctx, deps, item.id);
    expect(result.status).toBe("done");
    expect(decided).toEqual([
      {
        itemId: item.id,
        headSha: head,
        locks: {
          ciProof: { passed: true, detail: "strictly-proof success, tier A" },
          sonarGate: { passed: true, detail: "quality gate OK" },
        },
      },
    ]);
    expect(promoted[0].action).toEqual({
      action: "merge",
      reasons: ["promoted on independent receipts"],
    });
    expect(promoted[0].pr).toEqual({ number: 100, headSha: head });
    expect(promoted[0].gate).toEqual({
      headSha: head,
      checks: passedGate.checks,
      sonar: passedGate.sonar,
    });
    expect(finished()).toEqual({
      status: "merged",
      reason: "merged pull request #100",
    });
    expect(readItemState(stateDir, item.id)?.steps.promote).toEqual({
      status: "merged",
      prNumber: 100,
      mergeSha: "m".repeat(40),
      decision: "promote",
      reasons: ["promoted on independent receipts"],
    });
    expect(kernelLog()).toBe("promotion kernel: promote");
    expect(
      logs.some(
        (entry) => entry.type === "pr.merged" && entry.text === "merged pull request #100"
      )
    ).toBe(true);
  });

  it("hands a tier A change to a person when SonarQube is not set up", async () => {
    saveUpTo({ ...passedGate, sonar: undefined });
    const { deps, decided, promoted } = fakes(
      promote,
      {
        status: "needs_human",
        prNumber: 100,
        reasons: ["SonarQube is not set up for the target"],
      }
    );
    await promoteStep(ctx, deps, item.id);
    expect(decided[0].locks.sonarGate).toBeUndefined();
    expect(promoted[0].action).toEqual({
      action: "needs-human",
      reasons: ["SonarQube is not set up for the target"],
    });
    expect(finished()).toEqual({
      status: "needs_human",
      reason: "pull request #100 needs a person: SonarQube is not set up for the target",
    });
    expect(logs.some((entry) => entry.type === "pr.merged")).toBe(false);
  });

  it("hands a tier A change to a person when the proof check did not run on the head", async () => {
    saveUpTo({
      ...passedGate,
      checks: [{ name: "build-test", conclusion: "success" }],
    });
    const { deps, decided, promoted } = fakes(
      promote,
      {
        status: "needs_human",
        prNumber: 100,
        reasons: ["no strictly-proof check ran on the head"],
      }
    );
    await promoteStep(ctx, deps, item.id);
    expect(decided[0].locks.ciProof).toBeUndefined();
    expect(promoted[0].action).toEqual({
      action: "needs-human",
      reasons: ["no strictly-proof check ran on the head"],
    });
  });

  it("hands the change to a person when the head is not the tree Tirion left", async () => {
    saveUpTo(passedGate);
    const { deps, promoted } = fakes(
      promote,
      {
        status: "needs_human",
        prNumber: 100,
        reasons: ["the head is not the tree Tirion left"],
      },
      "f".repeat(40)
    );
    await promoteStep(ctx, deps, item.id);
    expect(promoted[0].action).toEqual({
      action: "needs-human",
      reasons: ["the head is not the tree Tirion left"],
    });
  });

  it("asks for a review of a tier B change", async () => {
    saveUpTo({ ...passedGate, tier: "B" });
    const { deps, decided, promoted } = fakes(
      { decision: "reject", reasonCodes: ["failed_receipt"] },
      {
        status: "needs_human",
        prNumber: 100,
        reasons: ["tier B needs review"],
      }
    );
    await promoteStep(ctx, deps, item.id);
    expect(decided[0].locks.ciProof).toEqual({
      passed: false,
      detail: "strictly-proof success, tier B",
    });
    expect(kernelLog()).toBe("promotion kernel: reject (failed_receipt)");
    expect(promoted[0].action).toEqual({
      action: "needs-human",
      reasons: ["tier B needs review"],
    });
  });

  it("opens an issue for a change that never got a pull request", async () => {
    saveUpTo({
      ...passedGate,
      tier: "BLOCKED",
      pr: undefined,
      tree: undefined,
      checks: [],
      checksStatus: "none",
      sonar: undefined,
      findings: ["guard: 1 new any"],
      reasons: ["any added"],
    });
    const { deps, decided, promoted } = fakes(promote, {
      status: "issue",
      issueNumber: 77,
      created: true,
    });
    await promoteStep(ctx, deps, item.id);
    expect(decided).toEqual([]);
    expect(kernelLog()).toBeUndefined();
    expect(promoted).toEqual([
      {
        item,
        tier: "BLOCKED",
        action: { action: "issue", reasons: ["tier BLOCKED", "any added"] },
        round: 0,
        findings: ["guard: 1 new any"],
        sessions: ["sess_1"],
      },
    ]);
    expect(finished()).toEqual({
      status: "issue",
      reason: "opened issue #77",
    });
  });

  it("describes a failed quality gate in the SonarQube lock", () => {
    const result = locksOf(
      {
        ...passedGate,
        sonar: {
          status: "ERROR",
          failed: ["new_bugs 1 > 0", "new_code_smells 2 > 0"],
        },
      },
      "strictly-proof"
    );
    expect(result.sonarGate).toEqual({
      passed: false,
      detail: "quality gate ERROR: new_bugs 1 > 0; new_code_smells 2 > 0",
    });
  });

  it("fails the CI lock when another required check failed on the head", () => {
    const result = locksOf(
      {
        ...passedGate,
        checks: [
          { name: "build-test", conclusion: "failure" },
          { name: "strictly-proof", conclusion: "success" },
        ],
        checksStatus: "failed",
      },
      "strictly-proof"
    );
    expect(result.ciProof).toEqual({
      passed: false,
      detail: "strictly-proof success, tier A, checks failed",
    });
  });

  it("fails the CI lock when the checks on the head timed out", () => {
    const result = locksOf({ ...passedGate, checksStatus: "timed_out" }, "strictly-proof");
    expect(result.ciProof).toEqual({
      passed: false,
      detail: "strictly-proof success, tier A, checks timed_out",
    });
  });

  it("sums up each outcome in one line", () => {
    expect(
      promoteSummary({
        status: "needs_human",
        prNumber: undefined,
        reasons: ["a", "b"],
      })
    ).toBe("the change needs a person: a; b");
    expect(
      promoteSummary({
        status: "issue",
        issueNumber: 5,
        created: false,
      })
    ).toBe("updated issue #5");
  });
});
