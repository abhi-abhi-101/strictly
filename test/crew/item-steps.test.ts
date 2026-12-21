import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import type { WorkItem } from "../../src/types.js";
import type { AppendInput } from "../../src/log/runlog.js";
import { newItemState, readItemState, saveItemState } from "../../src/crew/state.js";
import { briefStep, surveyStep, workSummary, type StepContext, type SurveyDeps } from "../../src/crew/item-steps.js";

const now = new Date("2026-01-05T21:00:00.000Z");
const base = "a".repeat(40);
const item: WorkItem = {
  id: "ratchet:noImplicitAny:lib/a.ts",
  job: "ratchet",
  flag: "noImplicitAny",
  path: "lib/a.ts",
  strictErrors: { TS7006: 2, TS7053: 1 },
  shortcuts: [],
  sonarIssues: [],
};
const fresh: WorkItem = { ...item, strictErrors: { TS7006: 3 } };

describe("item steps", () => {
  let dir: string;
  let logs: AppendInput[];

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-steps-"));
    logs = [];
    saveItemState(dir, newItemState("2026-01-05", item, 1, now), now);
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function context(): StepContext {
    return {
      night: "2026-01-05",
      stateDir: dir,
      now: () => now,
      log: (input: AppendInput): void => {
        logs.push(input);
      },
    };
  }

  function survey(found: WorkItem | undefined): SurveyDeps {
    return {
      baseSha: async () => base,
      surveyItem: async () => found,
    };
  }

  it("saves the base and the fresh item, then hands the item to the planner", async () => {
    const result = await surveyStep(context(), survey(fresh), item.id);
    expect(result.status).toBe("done");

    const saved = readItemState(dir, item.id);
    expect(saved?.steps.survey).toEqual({ baseSha: base, item: fresh });

    expect(logs).toEqual([
      {
        role: "surveyor",
        type: "step.start",
        text: "step 1/6 survey: " + item.id,
        item: item.id,
        step: "survey",
      },
      {
        role: "surveyor",
        type: "step.done",
        text: "step 1/6 survey: " + item.id + " done: 3 noImplicitAny errors at aaaaaaa",
        item: item.id,
        step: "survey",
      },
      {
        role: "surveyor",
        type: "handoff",
        text: "surveyor -> planner: 3 noImplicitAny errors at aaaaaaa",
        item: item.id,
        step: "survey",
      },
    ]);
  });

  it("does not survey an item again once its survey is saved", async () => {
    let baseCalls = 0;
    let surveyCalls = 0;
    const deps: SurveyDeps = {
      baseSha: async () => {
        baseCalls++;
        return base;
      },
      surveyItem: async () => {
        surveyCalls++;
        return fresh;
      },
    };

    const first = await surveyStep(context(), deps, item.id);
    expect(first.status).toBe("done");
    const second = await surveyStep(context(), deps, item.id);
    expect(second.status).toBe("saved");
    expect(baseCalls).toBe(1);
    expect(surveyCalls).toBe(1);
  });

  it("skips the item when nothing is left to fix, without a handoff", async () => {
    const result = await surveyStep(context(), survey(undefined), item.id);
    expect(result.status).toBe("done");

    const saved = readItemState(dir, item.id);
    expect(saved?.status).toBe("skipped");
    expect(saved?.reason).toBe("nothing left to fix at aaaaaaa");

    expect(logs.some((l) => l.type === "handoff")).toBe(false);

    const briefResult = await briefStep(context(), { brief: () => "text" }, item.id);
    expect(briefResult.status).toBe("finished");
  });

  it("briefs the fresh item and hands it to the migrator", async () => {
    await surveyStep(context(), survey(fresh), item.id);
    logs = [];

    let briefed: WorkItem | undefined;
    const briefDeps = {
      brief: (i: WorkItem) => {
        briefed = i;
        return "line one\nline two";
      },
    };

    const briefResult = await briefStep(context(), briefDeps, item.id);
    expect(briefResult.status).toBe("done");
    expect(briefed).toEqual(fresh);

    const saved = readItemState(dir, item.id);
    expect(saved?.steps.brief).toEqual({ text: "line one\nline two" });

    expect(logs).toContainEqual({
      role: "planner",
      type: "handoff",
      text: "planner -> migrator: brief of 2 lines for lib/a.ts",
      item: item.id,
      step: "brief",
    });
  });

  it("refuses to brief an item whose survey was not saved", async () => {
    await expect(
      briefStep(context(), { brief: () => "text" }, item.id)
    ).rejects.toThrow("the survey step has no valid saved output");
  });

  it("refuses a step for an item with no saved state", async () => {
    await expect(
      surveyStep(context(), survey(fresh), "ratchet:noImplicitAny:lib/missing.ts")
    ).rejects.toThrow("no saved state for item");
  });

  it("sums up shortcut and SonarQube items", () => {
    const shortcutItem: WorkItem = {
      id: "shortcut:1",
      job: "shortcut",
      path: "src/a.ts",
      strictErrors: {},
      shortcuts: [
        { kind: "any", line: 1, ageDays: 1 },
        { kind: "ignore", line: 2, ageDays: 1 },
      ],
      sonarIssues: [],
    };
    expect(workSummary(shortcutItem)).toBe("2 shortcuts");

    const sonarItem: WorkItem = {
      id: "sonar:1",
      job: "sonar",
      path: "src/b.ts",
      strictErrors: {},
      shortcuts: [],
      sonarIssues: [
        { key: "K1", rule: "R1", message: "M1", severity: "MAJOR", type: "BUG" },
      ],
    };
    expect(workSummary(sonarItem)).toBe("1 SonarQube issues");
  });
});
