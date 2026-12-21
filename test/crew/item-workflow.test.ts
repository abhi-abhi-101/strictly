import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { describe, it, beforeEach, afterEach, expect } from "vitest";
import { runItemWorkflow, itemRunId } from "../../src/crew/item-workflow.js";
import { newItemState, saveItemState, readItemState, finishItem, checkpointPath, loadCheckpoint } from "../../src/crew/state.js";
import type { ItemSteps, ItemRunOptions } from "../../src/crew/item-workflow.js";
import type { StepResult } from "../../src/crew/item-steps.js";
import type { ItemStep } from "../../src/crew/state.js";
import type { WorkItem } from "../../src/types.js";
import type { AppendInput } from "../../src/log/runlog.js";

describe("item workflow", () => {
  const now = new Date("2026-01-05T21:00:00.000Z");
  const item: WorkItem = {
    id: "ratchet:noImplicitAny:lib/a.ts",
    job: "ratchet",
    flag: "noImplicitAny",
    path: "lib/a.ts",
    strictErrors: { TS7006: 2 },
    shortcuts: [],
    sonarIssues: [],
  };

  let dir: string;
  let logs: AppendInput[];
  let calls: string[];

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-flow-"));
    logs = [];
    calls = [];
    saveItemState(dir, newItemState("2026-01-05", item, 1, now), now);
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function options(extra: Partial<ItemRunOptions> = {}): ItemRunOptions {
    return {
      night: "2026-01-05",
      stateDir: dir,
      journalFile: path.join(dir, "item-journal.db"),
      attempt: 1,
      now: () => now,
      log: (input: AppendInput): void => {
        logs.push(input);
      },
      ...extra,
    };
  }

  function recorded(step: ItemStep): (id: string) => Promise<StepResult> {
    return async () => {
      calls.push(step);
      return { step, status: "done", summary: step + " ok" };
    };
  }

  function fakeSteps(
    overrides: Partial<Record<ItemStep, (id: string) => Promise<StepResult>>> = {}
  ): ItemSteps {
    return {
      survey: overrides.survey ?? recorded("survey"),
      brief: overrides.brief ?? recorded("brief"),
      fix: overrides.fix ?? recorded("fix"),
      prove: overrides.prove ?? recorded("prove"),
      gate: overrides.gate ?? recorded("gate"),
      promote: overrides.promote ?? recorded("promote"),
    };
  }

  it("runs the six steps in order and keeps a checkpoint", async () => {
    const res = await runItemWorkflow(fakeSteps(), item.id, options());
    expect(res.status).toBe("succeeded");
    expect(res.resumedFrom).toBeUndefined();
    expect(calls).toEqual(["survey", "brief", "fix", "prove", "gate", "promote"]);
    expect(loadCheckpoint(dir, item.id)).toBeDefined();
    expect(itemRunId("2026-01-05", item.id, 1)).toBe("2026-01-05:ratchet:noImplicitAny:lib/a.ts:a1");
  });

  it("picks a stopped item up at its first unsaved step and repeats no finished step", async () => {
    const customSteps = fakeSteps({
      fix: async (id: string) => {
        const ckpt = checkpointPath(dir, id);
        if (fs.existsSync(ckpt)) {
          fs.copyFileSync(ckpt, path.join(dir, "after-brief.json"));
        }
        calls.push("fix");
        return { step: "fix", status: "done", summary: "fix ok" };
      },
    });

    await runItemWorkflow(customSteps, item.id, options());

    const afterBrief = path.join(dir, "after-brief.json");
    fs.copyFileSync(afterBrief, checkpointPath(dir, item.id));

    calls = [];
    logs = [];

    const res = await runItemWorkflow(
      fakeSteps(),
      item.id,
      options({ journalFile: path.join(dir, "second-journal.db") })
    );

    expect(res.resumedFrom).toBe(3);
    expect(res.status).toBe("succeeded");
    expect(calls).toEqual(["fix", "prove", "gate", "promote"]);
    expect(logs).toContainEqual({
      role: "supervisor",
      type: "night.resume",
      text: "picked up again from step 3 of 6",
      item: item.id,
    });
  });

  it("marks the item as an error when a step throws, and the workflow still finishes", async () => {
    const customSteps = fakeSteps({
      fix: async () => {
        calls.push("fix");
        throw new Error("boom");
      },
    });

    const res = await runItemWorkflow(customSteps, item.id, options());
    expect(res.status).toBe("succeeded");
    expect(res.itemStatus).toBe("error");

    const st = readItemState(dir, item.id);
    expect(st?.reason).toBe("the fix step failed: boom");
    expect(logs).toContainEqual({
      role: "migrator",
      type: "note",
      text: "step 3/6 fix: " + item.id + " failed: boom",
      item: item.id,
      step: "fix",
    });
    expect(calls).toContain("promote");
  });

  it("skips the item when its time box runs out, but still runs promote", async () => {
    const res = await runItemWorkflow(
      fakeSteps(),
      item.id,
      options({ deadline: new Date(now.getTime() - 1000) })
    );
    expect(calls).toEqual(["promote"]);
    expect(res.itemStatus).toBe("skipped");

    const st = readItemState(dir, item.id);
    expect(st?.reason).toBe("the item's time box ran out before the survey step");
  });

  it("logs how the item ended", async () => {
    const customSteps = fakeSteps({
      promote: async (id: string) => {
        calls.push("promote");
        const st = readItemState(dir, id);
        if (st) {
          finishItem(dir, st, "merged", "tier A merged", now);
        }
        return { step: "promote", status: "done", summary: "merged" };
      },
    });

    const res = await runItemWorkflow(customSteps, item.id, options());
    expect(res.itemStatus).toBe("merged");
    expect(logs).toContainEqual({
      role: "supervisor",
      type: "item.done",
      text: item.id + " merged: tier A merged",
      item: item.id,
    });
  });
});
