import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { git, addWorktree, resetWorktree, stageAndWriteTree } from "../../src/git/worktree.js";
import { loadTypeScript } from "../../src/prove/load-ts.js";
import type { SessionRow } from "../../src/ledger/ledger.js";
import type { WorkItem } from "../../src/types.js";
import type { Target } from "../../src/crew/target.js";
import type { FixInput } from "../../src/crew/item-steps.js";
import type { RepairRequest } from "../../src/crew/gate-step.js";
import { fixDeps, modelPool, repairDep, currentModel, MINUTE_LIMIT_WAIT_MS, type TirionSetup } from "../../src/crew/tirion-deps.js";

const util: WorkItem = {
  id: "ratchet:noImplicitAny:src/util.ts",
  job: "ratchet",
  flag: "noImplicitAny",
  path: "src/util.ts",
  strictErrors: { TS7006: 1 },
  diagnostics: ["src/util.ts(1,20): error TS7006: Parameter 'v' implicitly has an 'any' type."],
  shortcuts: [],
  sonarIssues: [],
};
const typed = {
  "src/util.ts": "export function id(v: number) { return v; }\n",
  "strict-files.json": "{\"noImplicitAny\": [\"src/util.ts\"], \"strictNullChecks\": []}\n",
};

type ToolEvent = { event: string; data: Record<string, string | number | boolean> };

describe("tirion deps", { timeout: 120000 }, () => {
  let root: string;
  let baseSha: string;
  let target: Target;
  let events: ToolEvent[];
  let sessions: SessionRow[];

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-tirion-deps-"));
    const repo = path.join(root, "target");
    fs.mkdirSync(path.join(repo, "src"), { recursive: true });
    await git(repo, ["init", "-q"]);
    await git(repo, ["config", "user.name", "t"]);
    await git(repo, ["config", "user.email", "t@example.com"]);
    fs.writeFileSync(
      path.join(repo, "tsconfig.json"),
      JSON.stringify(
        {
          compilerOptions: {
            target: "ES2022",
            module: "nodenext",
            moduleResolution: "nodenext",
            rootDir: "./src",
            outDir: "./dist",
            strict: false,
            types: [],
            skipLibCheck: true,
          },
          include: ["src/**/*"],
        },
        null,
        2
      )
    );
    fs.writeFileSync(path.join(repo, "src", "util.ts"), "export function id(v) { return v; }\n");
    fs.writeFileSync(path.join(repo, "strict-files.json"), "{\"noImplicitAny\": [], \"strictNullChecks\": []}\n");
    await git(repo, ["add", "."]);
    await git(repo, ["commit", "-q", "-m", "init"]);
    baseSha = await git(repo, ["rev-parse", "HEAD"]);
    target = {
      ts: loadTypeScript(process.cwd()).ts,
      baseWt: await addWorktree(repo, "night-base", baseSha),
      itemWt: await addWorktree(repo, "night-item", baseSha),
      tsconfig: "tsconfig.json",
      flags: ["noImplicitAny"],
      maxPlainCasts: 3,
    };
    fs.writeFileSync(path.join(root, "night.toml"), "schema_version = 1\n");
    fs.writeFileSync(path.join(root, "auth.toml"), "[provider_profiles.google.authentication.primary]\nsource = \"stored\"\n");
    events = [];
    sessions = [];
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function script(turns: { scenario: string; writes?: Record<string, string> }[]): string {
    const file = path.join(root, "script.json");
    fs.writeFileSync(file, JSON.stringify({ turns }, null, 2));
    return file;
  }

  function setup(scriptPath: string, sleeps: number[] = []): TirionSetup {
    return {
      ledger: {
        addSession: (row) => {
          sessions.push(row);
        },
      },
      stateDir: path.join(root, "state"),
      settingsBase: path.join(root, "night.toml"),
      authFrom: path.join(root, "auth.toml"),
      timeoutSec: 60,
      firstTurnRequests: 10,
      repairTurnRequests: 10,
      maxRepairRounds: 1,
      command: process.execPath,
      commandArgs: [path.resolve("test/fake-tirion.ts"), "--fake-script", scriptPath],
      graceSec: 5,
      log: (event, data) => {
        events.push({ event, data });
      },
      now: () => new Date(),
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    };
  }

  function logged(event: string, field: string): unknown[] {
    return events.filter((e) => e.event === event).map((e) => e.data[field]);
  }

  function fixInput(): FixInput {
    return { item: util, baseSha, brief: "Type the parameter.", attempt: 1 };
  }

  function repairRequest(tree: string): RepairRequest {
    return { item: util, baseSha, tree, sessionId: "sess_abc", brief: "Remove the unnecessary cast.", round: 1 };
  }

  async function prTree(): Promise<string> {
    fs.writeFileSync(path.join(target.itemWt, "src", "util.ts"), "export function id(v: number) { return v as number; }\n");
    fs.writeFileSync(path.join(target.itemWt, "strict-files.json"), typed["strict-files.json"]);
    const tree = await stageAndWriteTree(target.itemWt);
    await resetWorktree(target.itemWt, baseSha);
    return tree;
  }

  it("fixes an item with the first model that has requests left", async () => {
    const pool = modelPool(["m1", "m2"]);
    const result = await fixDeps(target, setup(script([{ scenario: "ok", writes: typed }])), pool).fix(fixInput());
    expect(result.status).toBe("proved");
    expect(result.view?.tier).toBe("A");
    expect(logged("tirion-start", "model")).toEqual(["m1"]);
    expect(pool.out.size).toBe(0);
  });

  it("moves to the next model when one reaches its daily limit and remembers it", async () => {
    const pool = modelPool(["m1", "m2"]);
    const deps = fixDeps(target, setup(script([{ scenario: "ratelimit" }, { scenario: "ok", writes: typed }])), pool);
    expect((await deps.fix(fixInput())).status).toBe("proved");
    expect(logged("tirion-start", "model")).toEqual(["m1", "m2"]);
    expect([...pool.out]).toEqual(["m1"]);
    expect(logged("model-out", "model")).toEqual(["m1"]);
    expect((await deps.fix(fixInput())).status).toBe("proved");
    expect(logged("tirion-start", "model")).toEqual(["m1", "m2", "m2"]);
  });

  it("reports the daily limit only when every model is out", async () => {
    const pool = modelPool(["m1", "m2"]);
    const deps = fixDeps(target, setup(script([{ scenario: "ratelimit" }])), pool);
    const first = await deps.fix(fixInput());
    expect(first.status).toBe("tirion-failed");
    expect(first.daily).toBe(true);
    expect(first.stopKind).toBe("rate_limited");
    expect([...pool.out]).toEqual(["m1", "m2"]);
    expect(logged("tirion-start", "model")).toHaveLength(2);
    const second = await deps.fix(fixInput());
    expect(second.status).toBe("tirion-failed");
    expect(logged("tirion-start", "model")).toHaveLength(2);
  });

  it("resumes the session from the pull request's tree for a SonarQube repair and proves the result", async () => {
    const tree = await prTree();
    const turns = [{ scenario: "ok", writes: { "src/util.ts": typed["src/util.ts"] } }];
    const outcome = await repairDep(target, setup(script(turns)), modelPool(["m1"]))(repairRequest(tree));
    expect(outcome.tree).toBeDefined();
    expect(outcome.tree).not.toBe(tree);
    expect(outcome.proof?.view.tier).toBe("A");
    expect(outcome.sessionId).toBe("sess_abc");
    expect(logged("tirion-start", "round")).toEqual([11]);
    expect(sessions.map((row) => row.round)).toEqual([11]);
  });

  it("gives no proof when the repair changes nothing", async () => {
    const tree = await prTree();
    const outcome = await repairDep(target, setup(script([{ scenario: "ok" }])), modelPool(["m1"]))(repairRequest(tree));
    expect(outcome.tree).toBeUndefined();
    expect(outcome.proof).toBeUndefined();
    expect(outcome.sessionId).toBe("sess_abc");
  });

  it("does not start Tirion for a repair when every model is out", async () => {
    const pool = modelPool(["m1"]);
    pool.out.add("m1");
    const outcome = await repairDep(target, setup(script([{ scenario: "ok" }])), pool)(repairRequest("d".repeat(40)));
    expect(outcome).toEqual({ tree: undefined, sessionId: "sess_abc", requests: 0, proof: undefined });
    expect(events).toEqual([]);
  });

  it("waits and tries again when a model hits its per-minute limit", async () => {
    const pool = modelPool(["m1", "m2"]);
    const sleeps: number[] = [];
    const turns = [{ scenario: "minutelimit" }, { scenario: "ok", writes: typed }];
    const result = await fixDeps(target, setup(script(turns), sleeps), pool).fix(fixInput());
    expect(result.status).toBe("proved");
    expect(sleeps).toEqual([MINUTE_LIMIT_WAIT_MS]);
    expect(logged("model-wait", "model")).toEqual(["m1"]);
    expect(logged("tirion-start", "model")).toEqual(["m1", "m1"]);
    expect(pool.out.size).toBe(0);
  });

  it("stops after two waits on the per-minute limit", async () => {
    const pool = modelPool(["m1", "m2"]);
    const sleeps: number[] = [];
    const turns = [{ scenario: "minutelimit" }, { scenario: "minutelimit" }, { scenario: "minutelimit" }];
    const result = await fixDeps(target, setup(script(turns), sleeps), pool).fix(fixInput());
    expect(result.status).toBe("tirion-failed");
    expect(result.stopKind).toBe("rate_limited");
    expect(result.daily).toBe(false);
    expect(sleeps).toEqual([MINUTE_LIMIT_WAIT_MS, MINUTE_LIMIT_WAIT_MS]);
    expect(logged("tirion-start", "model")).toEqual(["m1", "m1", "m1"]);
  });

  it("rests a busy model and fixes the item with the next one", async () => {
    const pool = modelPool(["m1", "m2"]);
    const result = await fixDeps(target, setup(script([{ scenario: "busy" }, { scenario: "ok", writes: typed }])), pool).fix(fixInput());
    expect(result.status).toBe("proved");
    expect(logged("tirion-start", "model")).toEqual(["m1", "m2"]);
    expect(logged("model-resting", "model")).toEqual(["m1"]);
    expect(pool.out.size).toBe(0);
    expect(currentModel(pool)).toBe("m2");
  });

  it("gives up on a busy provider when no other model is awake", async () => {
    const pool = modelPool(["m1"]);
    const result = await fixDeps(target, setup(script([{ scenario: "busy" }])), pool).fix(fixInput());
    expect(result.status).toBe("tirion-failed");
    expect(result.stopKind).toBe("provider_busy");
    expect(logged("tirion-start", "model")).toEqual(["m1"]);
  });

  it("picks the model whose rest ends first when every model rests", async () => {
    const pool = modelPool(["m1", "m2"]);
    pool.restUntil.set("m1", 2000);
    pool.restUntil.set("m2", 1000);
    expect(currentModel(pool, 0)).toBe("m2");
    expect(currentModel(pool, 1500)).toBe("m2");
    expect(currentModel(pool, 3000)).toBe("m1");
    pool.out.add("m2");
    expect(currentModel(pool, 0)).toBe("m1");
    pool.out.add("m1");
    expect(currentModel(pool, 0)).toBeUndefined();
  });
});
