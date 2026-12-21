import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { WorkItem, GuardCounts } from "../../src/types.js";
import type { CardFacts } from "../../src/gate/evidence-card.js";
import type { SonarOutcome, ChecksOutcome } from "../../src/gate/checks.js";
import type { OpenPrResult } from "../../src/gate/pull-request.js";
import type { SonarIssue } from "../../src/sonar/client.js";
import type { AppendInput } from "../../src/log/runlog.js";
import type { StepContext } from "../../src/crew/item-steps.js";
import { newItemState, saveItemState, recordStep, readItemState } from "../../src/crew/state.js";
import { gateStep, GateOutputSchema, type GateOutput, type GateStepDeps, type OpenPrRequest, type RepairOutcome, type RepairRequest } from "../../src/crew/gate-step.js";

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
const passing: SonarOutcome = { status: "OK", failed: [], issues: [] };

function issue(file: string): SonarIssue {
  return {
    key: "k1",
    rule: "typescript:S4325",
    component: "proj:" + file,
    line: 3,
    message: "Remove this unnecessary cast.",
  };
}

function failing(file: string): SonarOutcome {
  return {
    status: "ERROR",
    failed: ["new_code_smells 1 > 0"],
    issues: [issue(file)],
  };
}

function repairedTo(newTree: string): RepairOutcome {
  return {
    tree: newTree,
    sessionId: "sess_1",
    requests: 3,
    proof: {
      view: {
        tier: "A",
        reasons: [],
        findings: [],
        guardReasons: [],
        jsChanged: false,
        jsDiff: "",
        diagnostics: [],
      },
      facts,
    },
  };
}

function fakes(
  sonar: SonarOutcome[] | undefined,
  repairs: RepairOutcome[],
  maxRepairRounds: number
): { deps: GateStepDeps; opened: OpenPrRequest[]; repaired: RepairRequest[] } {
  const opened: OpenPrRequest[] = [];
  const repaired: RepairRequest[] = [];
  const sonarLeft = sonar === undefined ? undefined : [...sonar];
  const repairsLeft = [...repairs];
  const openPr = async (input: OpenPrRequest): Promise<OpenPrResult> => {
    opened.push(input);
    const first = opened.length === 1;
    return {
      prNumber: 100,
      url: "https://github.test/pull/100",
      headSha: (first ? "c" : "d").repeat(40),
      branch: "strictly/b",
      created: first,
    };
  };
  const waitChecks = async (): Promise<ChecksOutcome> => ({
    status: "passed",
    checks: [
      { name: "build-test", conclusion: "success" },
      { name: "strictly-proof", conclusion: "success" },
    ],
    missing: [],
  });
  const sonarGate = sonarLeft === undefined ? undefined : async (): Promise<SonarOutcome> => {
    const next = sonarLeft.shift();
    if (next === undefined) {
      throw new Error("no more SonarQube outcomes");
    }
    return next;
  };
  const repair = async (input: RepairRequest): Promise<RepairOutcome> => {
    repaired.push(input);
    const next = repairsLeft.shift();
    if (next === undefined) {
      throw new Error("no more repairs");
    }
    return next;
  };
  const deps: GateStepDeps = {
    openPr,
    waitChecks,
    sonarGate,
    repair,
    maxRepairRounds,
  };
  return { deps, opened, repaired };
}

describe("gate step", () => {
  let stateDir: string;
  let logs: AppendInput[];
  let ctx: StepContext;

  beforeEach(() => {
    stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-gate-"));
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

  function saveUpTo(tier: "A" | "B" | "C" | "BLOCKED"): void {
    let state = saveItemState(stateDir, newItemState("2026-01-05", item, 1, now), now);
    state = recordStep(stateDir, state, "survey", { baseSha: base, item }, now);
    state = recordStep(stateDir, state, "brief", { text: "brief" }, now);
    state = recordStep(
      stateDir,
      state,
      "fix",
      {
        status: "proved",
        tier,
        sessionId: "sess_1",
        tree,
        rounds: [{ purpose: "first", tier }],
        requests: 4,
        summary: "Typed the parameters.",
        daily: false,
      },
      now
    );
    recordStep(stateDir, state, "prove", { tier, facts, findings: [], reasons: [] }, now);
  }

  function savedGate(): GateOutput {
    const s = readItemState(stateDir, item.id);
    const g = s?.steps.gate;
    return GateOutputSchema.parse(g);
  }

  function logged(text: string): boolean {
    return logs.some((entry) => entry.text === text);
  }

  it("opens a pull request with the evidence card and records the checks", async () => {
    saveUpTo("A");
    const { deps, opened } = fakes(undefined, [], 2);
    const result = await gateStep(ctx, deps, item.id);
    expect(result.summary).toBe("pull request #100, checks passed");
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({
      round: 0,
      parentSha: base,
      tree,
      tier: "A",
      sessionIds: ["sess_1"],
      summary: "Typed the parameters.",
    });
    expect(opened[0].card).toContain("Tier A:");
    const g = savedGate();
    expect(g.pr?.number).toBe(100);
    expect(g.checksStatus).toBe("passed");
    expect(g.repairRounds).toBe(0);
    expect(g.sonar).toBeUndefined();
    expect(logged("opened pull request #100 at ccccccc")).toBe(true);
  });

  it("sends SonarQube's issues in the file back to Tirion and updates the pull request", async () => {
    saveUpTo("A");
    const { deps, opened, repaired } = fakes(
      [failing("lib/a.ts"), passing],
      [repairedTo("e".repeat(40))],
      2
    );
    const result = await gateStep(ctx, deps, item.id);
    expect(repaired).toHaveLength(1);
    expect(repaired[0]).toMatchObject({
      round: 1,
      tree,
      sessionId: "sess_1",
    });
    expect(repaired[0].brief).toContain("line 3: S4325");
    expect(opened).toHaveLength(2);
    expect(opened[1]).toMatchObject({
      round: 1,
      parentSha: "c".repeat(40),
      tree: "e".repeat(40),
    });
    const g = savedGate();
    expect(g.repairRounds).toBe(1);
    expect(g.sonar?.status).toBe("OK");
    expect(g.tree).toBe("e".repeat(40));
    expect(logged("gatekeeper -> migrator: 1 SonarQube issue in lib/a.ts")).toBe(true);
    expect(result.summary.endsWith("after 1 SonarQube repair round")).toBe(true);
  });

  it("stops repairing after the configured number of rounds", async () => {
    saveUpTo("A");
    const { deps, opened, repaired } = fakes(
      [failing("lib/a.ts"), failing("lib/a.ts"), failing("lib/a.ts")],
      [repairedTo("e".repeat(40)), repairedTo("f".repeat(40))],
      1
    );
    await gateStep(ctx, deps, item.id);
    expect(repaired).toHaveLength(1);
    expect(opened).toHaveLength(2);
    const g = savedGate();
    expect(g.repairRounds).toBe(1);
    expect(g.sonar?.status).toBe("ERROR");
  });

  it("keeps the pull request as it was when the repair does not prove", async () => {
    saveUpTo("A");
    const { deps, opened } = fakes(
      [failing("lib/a.ts")],
      [{ tree: undefined, sessionId: "sess_1", requests: 2, proof: undefined }],
      2
    );
    await gateStep(ctx, deps, item.id);
    expect(opened).toHaveLength(1);
    const g = savedGate();
    expect(g.reasons).toContain("the SonarQube repair did not give a proved change");
    expect(g.pr?.headSha).toBe("c".repeat(40));
  });

  it("does not ask for a repair when the failed gate has no issues in the file", async () => {
    saveUpTo("A");
    const { deps, repaired } = fakes([failing("lib/b.ts")], [], 2);
    await gateStep(ctx, deps, item.id);
    expect(repaired).toHaveLength(0);
    const g = savedGate();
    expect(g.sonar?.status).toBe("ERROR");
  });

  it("does not open a pull request for a blocked change", async () => {
    saveUpTo("BLOCKED");
    const { deps, opened } = fakes(undefined, [], 2);
    const result = await gateStep(ctx, deps, item.id);
    expect(opened).toHaveLength(0);
    expect(result.summary).toBe("no pull request for tier BLOCKED");
    const g = savedGate();
    expect(g.checksStatus).toBe("none");
    expect(g.pr).toBeUndefined();
  });
});
