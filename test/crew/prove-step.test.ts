import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { GuardCounts, Tier, WorkItem } from "../../src/types.js";
import type { ProofView } from "../../src/migrate/fix-loop.js";
import type { CardFacts } from "../../src/gate/evidence-card.js";
import type { AppendInput } from "../../src/log/runlog.js";
import type { StepContext } from "../../src/crew/item-steps.js";
import { newItemState, saveItemState, recordStep, readItemState } from "../../src/crew/state.js";
import { proveStep, type ProveStepDeps } from "../../src/crew/prove-step.js";

const now = new Date("2026-01-05T21:00:00.000Z");
const base = "a".repeat(40);
const tree = "b".repeat(40);
const item: WorkItem = {
  id: "ratchet:noImplicitAny:lib/a.ts",
  job: "ratchet",
  flag: "noImplicitAny",
  path: "lib/a.ts",
  strictErrors: { TS7006: 2 },
  shortcuts: [],
  sonarIssues: [],
};
const zero: GuardCounts = {
  anyKeyword: 0,
  tsIgnore: 0,
  tsExpectError: 0,
  tsNocheck: 0,
  eslintDisable: 0,
  nosonar: 0,
  doubleCast: 0,
  nonNull: 0,
  definiteAssignment: 0,
  definiteAssignmentDecorated: 0,
  plainCast: 0,
};
const facts: CardFacts = {
  js: { changed: false, files: [], diff: "" },
  dts: { changed: false, files: [], diff: "" },
  guardBefore: zero,
  guardAfter: zero,
  guardVerdict: "clean",
  strict: [{ flag: "noImplicitAny", before: 2, after: 0 }],
  changedFiles: ["lib/a.ts"],
  reasons: [],
};

function view(tier: Tier, reasons: string[]): ProofView {
  return {
    tier,
    reasons,
    findings: [],
    guardReasons: [],
    jsChanged: false,
    jsDiff: "",
    diagnostics: [],
  };
}

describe("prove step", () => {
  let stateDir: string;
  let logs: AppendInput[];
  let ctx: StepContext;

  beforeEach(() => {
    stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-prove-"));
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

  function saveUpTo(fix: unknown): void {
    let state = saveItemState(stateDir, newItemState("2026-01-05", item, 1, now), now);
    state = recordStep(stateDir, state, "survey", { baseSha: base, item }, now);
    state = recordStep(stateDir, state, "brief", { text: "brief" }, now);
    recordStep(stateDir, state, "fix", fix, now);
  }

  function savedProve(): unknown {
    return readItemState(stateDir, item.id)?.steps.prove;
  }

  it("proves the tree Tirion left and saves the facts for the card", async () => {
    saveUpTo({ status: "proved", tier: "A", tree, rounds: [{ purpose: "first", tier: "A" }], requests: 4, daily: false });
    const inputs: { item: WorkItem; baseSha: string; tree: string }[] = [];
    const deps: ProveStepDeps = {
      prove: async (input) => {
        inputs.push(input);
        return { view: view("A", []), facts };
      },
    };
    const result = await proveStep(ctx, deps, item.id);
    expect(result).toEqual({ step: "prove", status: "done", summary: "tier A" });
    expect(inputs).toEqual([{ item, baseSha: base, tree }]);
    expect(savedProve()).toEqual({ tier: "A", facts, findings: [], reasons: [] });
    expect(
      logs.some((entry) => entry.type === "handoff" && entry.text === "prover -> gatekeeper: tier A"),
    ).toBe(true);
  });

  it("gives the reasons of a tier B in the summary", async () => {
    saveUpTo({ status: "proved", tier: "B", tree, rounds: [{ purpose: "first", tier: "B" }], requests: 4, daily: false });
    const deps: ProveStepDeps = {
      prove: async () => ({ view: view("B", ["JavaScript output changed"]), facts }),
    };
    const result = await proveStep(ctx, deps, item.id);
    expect(result.summary).toBe("tier B: JavaScript output changed");
  });

  it("records a fix without a change as tier C without proving", async () => {
    saveUpTo({ status: "no-change", rounds: [{ purpose: "first", tier: "NOCHANGE" }], requests: 6, daily: false });
    const deps: ProveStepDeps = {
      prove: async () => {
        throw new Error("prove must not run");
      },
    };
    const result = await proveStep(ctx, deps, item.id);
    expect(result.summary).toBe("tier C: Tirion made no change");
    expect(savedProve()).toEqual({ tier: "C", findings: [], reasons: ["Tirion made no change"] });
  });

  it("refuses to prove an item whose fix was not saved", async () => {
    const state = saveItemState(stateDir, newItemState("2026-01-05", item, 1, now), now);
    recordStep(stateDir, state, "survey", { baseSha: base, item }, now);
    const deps: ProveStepDeps = {
      prove: async () => ({ view: view("A", []), facts }),
    };
    await expect(proveStep(ctx, deps, item.id)).rejects.toThrow("the fix step has no valid saved output");
  });
});
