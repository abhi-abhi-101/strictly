import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Ledger } from "../../src/ledger/ledger.js";
import { openPromotionLedger } from "../../src/gate/promotion.js";
import { git } from "../../src/git/worktree.js";
import type { CheckRun } from "../../src/github/client.js";
import type { SonarClient } from "../../src/sonar/client.js";
import type { WorkItem } from "../../src/types.js";
import type { GateStepDeps } from "../../src/crew/gate-step.js";
import { gateDeps, mergedTonight, promoteDeps, type GateSetup } from "../../src/crew/gate-deps.js";

const night = "2026-01-05";
const sha = "c".repeat(40);
const item: WorkItem = {
  id: "ratchet:noImplicitAny:lib/a.ts",
  job: "ratchet",
  flag: "noImplicitAny",
  path: "lib/a.ts",
  strictErrors: {},
  shortcuts: [],
  sonarIssues: [],
};

function unused(): Promise<never> {
  return Promise.reject(new Error("not used in this test"));
}

function fakeGitHub(runs: CheckRun[], asked: string[]): GateSetup["github"] {
  return {
    findPrByHead: unused,
    createPr: unused,
    updateIssue: unused,
    addLabels: unused,
    listCheckRuns: async (headSha) => {
      asked.push(headSha);
      return runs;
    },
    getPr: unused,
    mergePr: unused,
    upsertComment: unused,
    findOrCreateIssue: unused,
  };
}

function run(name: string): CheckRun {
  return { name, status: "completed", conclusion: "success", head_sha: sha };
}

const noRepair: GateStepDeps["repair"] = async () => ({
  tree: undefined,
  sessionId: undefined,
  requests: 0,
  proof: undefined,
});

describe("gate deps", { timeout: 60000 }, () => {
  let dir: string;
  let ledger: Ledger;
  let promotions: ReturnType<typeof openPromotionLedger>;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-gate-deps-"));
    ledger = Ledger.open(path.join(dir, "ledger.db"));
    promotions = openPromotionLedger(path.join(dir, "promotions.jsonl"));
  });

  afterEach(() => {
    ledger.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function setupWith(github: GateSetup["github"], sonar: GateSetup["sonar"], repoDir: string): GateSetup {
    return {
      github,
      sonar,
      ledger,
      promotions,
      night,
      remote: "origin",
      baseBranch: "main",
      author: { name: "Strictly crew", email: "crew@example.com" },
      commitDate: "2026-01-05T21:00:00+05:30",
      repoDir,
      itemWt: path.join(dir, "wt"),
      tsconfig: "tsconfig.build.json",
      requiredChecks: ["build-test", "strictly-proof"],
      proofCheck: "strictly-proof",
      gateTimeoutMs: 1000,
      pollMs: 10,
      maxRepairRounds: 2,
      maxMerges: 20,
      log: () => undefined,
      sleep: () => Promise.resolve(),
    };
  }

  it("waits for the required checks on the pull request head", async () => {
    const asked: string[] = [];
    const deps = gateDeps(setupWith(fakeGitHub([run("build-test"), run("strictly-proof")], asked), undefined, dir), noRepair, { index: 2, total: 5 });
    expect((await deps.waitChecks(sha)).status).toBe("passed");
    expect(asked).toEqual([sha]);
    expect(deps.maxRepairRounds).toBe(2);
    expect(deps.tsconfig).toBe("tsconfig.build.json");
    expect(deps.position).toEqual({ index: 2, total: 5 });
  });

  it("has no SonarQube gate when SonarQube is not set up", () => {
    expect(gateDeps(setupWith(fakeGitHub([], []), undefined, dir), noRepair).sonarGate).toBeUndefined();
  });

  it("reads the SonarQube gate of the pull request", async () => {
    const asked: unknown[] = [];
    const client: Pick<SonarClient, "projectStatus" | "searchIssues"> = {
      projectStatus: async (input) => {
        asked.push(input);
        return { status: "OK", conditions: [] };
      },
      searchIssues: async () => [],
    };
    const deps = gateDeps(setupWith(fakeGitHub([], []), { client, projectKey: "p" }, dir), noRepair);
    expect((await deps.sonarGate?.(12))?.status).toBe("OK");
    expect(asked).toEqual([{ projectKey: "p", pullRequest: "12" }]);
  });

  it("counts only tonight's merges", () => {
    ledger.upsertItem({ night: "2026-01-05", id: "ratchet:noImplicitAny:lib/a.ts", job: "ratchet", flag: "noImplicitAny", path: "lib/a.ts" });
    ledger.upsertItem({ night: "2026-01-05", id: "ratchet:noImplicitAny:lib/b.ts", job: "ratchet", flag: "noImplicitAny", path: "lib/b.ts" });
    ledger.upsertItem({ night: "2026-01-04", id: "ratchet:noImplicitAny:lib/c.ts", job: "ratchet", flag: "noImplicitAny", path: "lib/c.ts" });
    ledger.setItemStatus("2026-01-05", "ratchet:noImplicitAny:lib/a.ts", "merged");
    ledger.setItemStatus("2026-01-04", "ratchet:noImplicitAny:lib/c.ts", "merged");
    expect(promoteDeps(setupWith(fakeGitHub([], []), undefined, dir)).mergesSoFar()).toBe(1);
    expect(mergedTonight(ledger, night)).toBe(1);
  });

  it("records each promotion decision in the promotion ledger", () => {
    const result = promoteDeps(setupWith(fakeGitHub([], []), undefined, dir)).decide("item-1", sha, { ciProof: { passed: true, detail: "strictly-proof success" }, sonarGate: { passed: true, detail: "quality gate OK" } });
    expect(result.decision).toBe("promote");
    expect(promotions.size()).toBe(1);
  });

  it("gives the tree of a pull request head", async () => {
    const repo = path.join(dir, "repo");
    fs.mkdirSync(repo, { recursive: true });
    await git(repo, ["init", "-q"]);
    await git(repo, ["config", "user.name", "t"]);
    await git(repo, ["config", "user.email", "t@example.com"]);
    fs.writeFileSync(path.join(repo, "a.txt"), "a\n");
    await git(repo, ["add", "a.txt"]);
    await git(repo, ["commit", "-q", "-m", "init"]);
    const head = await git(repo, ["rev-parse", "HEAD"]);
    const expected = await git(repo, ["rev-parse", "HEAD^{tree}"]);
    expect(await promoteDeps(setupWith(fakeGitHub([], []), undefined, repo)).headTree(head)).toBe(expected);
  });

  it("hands a change without a pull request to a person without calling GitHub", async () => {
    ledger.upsertItem({ night, id: item.id, job: "ratchet", flag: "noImplicitAny", path: "lib/a.ts" });
    const result = await promoteDeps(setupWith(fakeGitHub([], []), undefined, dir)).promote({ item, tier: "B", action: { action: "needs-human", reasons: ["tier B needs review"] }, round: 0 });
    expect(result).toEqual({ status: "needs_human", prNumber: undefined, reasons: ["tier B needs review"] });
    expect(ledger.getItem(night, item.id)?.status).toBe("needs_human");
  });
});
