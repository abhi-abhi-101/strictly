import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import type { WorkItem, ItemStatus } from "../../src/types.js";
import type { ShiftDeps, ShiftOptions, ShiftPlan } from "../../src/crew/shift.js";
import { runShift } from "../../src/crew/shift.js";
import { RunLog } from "../../src/log/runlog.js";
import { readItemState, finishItem } from "../../src/crew/state.js";
import type { NightCounts } from "../../src/crew/night.js";

describe("shift", () => {
  let dir: string;
  let stateDir: string;
  let runDir: string;
  const night = "2026-01-05";
  const start = new Date("2026-01-05T21:00:00.000Z");
  let clock: number;
  let now: () => Date;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-shift-"));
    stateDir = path.join(dir, "state");
    runDir = path.join(dir, "runs", night);
    clock = start.getTime();
    now = () => new Date(clock);
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function item(file: string): WorkItem {
    return {
      id: "ratchet:noImplicitAny:" + file,
      job: "ratchet",
      flag: "noImplicitAny",
      path: file,
      strictErrors: { TS7006: 1 },
      shortcuts: [],
      sonarIssues: [],
    };
  }

  const items = [item("lib/a.ts"), item("lib/b.ts"), item("lib/c.ts")];

  function fakes(onItem?: (item: WorkItem) => void): {
    deps: ShiftDeps;
    ran: string[];
    slept: number[];
    reports: NightCounts[];
    plans: number[];
  } {
    const ran: string[] = [];
    const slept: number[] = [];
    const reports: NightCounts[] = [];
    const plans: number[] = [];

    const deps: ShiftDeps = {
      plan: async (): Promise<ShiftPlan> => {
        plans.push(1);
        return {
          baseSha: "a".repeat(40),
          items,
          skipped: [],
        };
      },
      runItem: async (it: WorkItem): Promise<ItemStatus | undefined> => {
        ran.push(it.id);
        if (onItem) {
          onItem(it);
        }
        const state = readItemState(stateDir, it.id);
        if (state && !state.status) {
          finishItem(stateDir, state, "merged", "tier A merged", now());
        }
        return "merged";
      },
      report: async (_night: string, counts): Promise<string> => {
        reports.push(counts);
        return "runs/" + night + "/report.md";
      },
      sleep: async (ms: number): Promise<void> => {
        slept.push(ms);
      },
      now,
    };

    return { deps, ran, slept, reports, plans };
  }

  function options(extra: Partial<ShiftOptions> = {}): ShiftOptions {
    return {
      night,
      stateDir,
      journalFile: path.join(stateDir, "journal.db"),
      log: RunLog.open(runDir, night, { clock: { now } }),
      nightHours: 8,
      untouchedHours: 6,
      maxModelRequestsPerNight: 700,
      paceSeconds: 60,
      ...extra,
    };
  }

  function eventTypes(): string[] {
    const eventsPath = path.join(runDir, "events.jsonl");
    if (!fs.existsSync(eventsPath)) {
      return [];
    }
    const content = fs.readFileSync(eventsPath, "utf8");
    return content
      .split("\n")
      .filter((l) => l.trim() !== "")
      .map((line): string => {
        const parsed: unknown = JSON.parse(line);
        if (typeof parsed === "object" && parsed !== null && "type" in parsed && typeof parsed.type === "string") {
          return parsed.type;
        }
        return "";
      });
  }

  it("works through the queue in order, paces between items and reports once", async () => {
    const f = fakes();
    const result = await runShift(f.deps, options());
    expect(result.status).toBe("finished");
    if (result.status === "finished") {
      expect(result.resumed).toBe(false);
      expect(result.tookOver).toBe(false);
      expect(result.reportedTo).toBe("runs/" + night + "/report.md");
    }
    expect(f.ran).toEqual(items.map((i) => i.id));
    expect(f.slept).toEqual([60000, 60000]);
    expect(f.reports.length).toBe(1);
    expect(f.reports[0].merged).toBe(3);
    const types = eventTypes();
    expect(types[0]).toBe("night.start");
    expect(types[types.length - 2]).toBe("report.sent");
    expect(types[types.length - 1]).toBe("night.end");
    expect(fs.existsSync(path.join(stateDir, "shift.lock"))).toBe(false);
  });

  it("refuses to start while another live shift holds the lock", async () => {
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(
      path.join(stateDir, "shift.lock"),
      JSON.stringify({ pid: 424242, night, startedAt: start.toISOString() }, null, 2)
    );
    const f = fakes();
    const result = await runShift(f.deps, options({ isAlive: () => true }));
    expect(result.status).toBe("refused");
    if (result.status === "refused") {
      expect(result.holder.pid).toBe(424242);
    }
    expect(f.ran).toEqual([]);
  });

  it("takes over the night of a shift that died", async () => {
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(
      path.join(stateDir, "shift.lock"),
      JSON.stringify({ pid: 424242, night, startedAt: start.toISOString() }, null, 2)
    );
    const f = fakes();
    const result = await runShift(f.deps, options({ isAlive: () => false }));
    expect(result.status).toBe("finished");
    if (result.status === "finished") {
      expect(result.tookOver).toBe(true);
    }
    expect(eventTypes()).toContain("auto-restart");
    expect(f.ran).toEqual(items.map((i) => i.id));
  });

  it("skips the rest of the queue after a STOP file and still reports", async () => {
    const f = fakes((it) => {
      if (it.path === "lib/a.ts") {
        fs.mkdirSync(stateDir, { recursive: true });
        fs.writeFileSync(path.join(stateDir, "STOP"), "stop");
      }
    });
    const result = await runShift(f.deps, options());
    expect(result.status).toBe("finished");
    expect(f.ran).toEqual([items[0].id]);
    const bState = readItemState(stateDir, items[1].id);
    expect(bState?.status).toBe("skipped");
    expect(bState?.reason).toBe("a STOP file asked the night to stop");
    expect(f.reports.length).toBe(1);
    expect(f.reports[0].skipped).toBe(2);
    expect(f.reports[0].merged).toBe(1);
  });

  it("stops starting items when the night's hours are over", async () => {
    const f = fakes((it) => {
      if (it.path === "lib/a.ts") {
        clock += 9 * 3600000;
      }
    });
    const result = await runShift(f.deps, options());
    expect(result.status).toBe("finished");
    expect(f.ran).toEqual([items[0].id]);
    expect(f.reports[0].skipped).toBe(2);
    expect(eventTypes()).toContain("untouched.reached");
  });

  it("marks an item as an error when running it throws, and goes on", async () => {
    const f = fakes();
    const originalRunItem = f.deps.runItem;
    f.deps.runItem = async (it: WorkItem): Promise<ItemStatus | undefined> => {
      if (it.path === "lib/b.ts") {
        throw new Error("boom");
      }
      return originalRunItem(it);
    };
    const result = await runShift(f.deps, options());
    expect(result.status).toBe("finished");
    const bState = readItemState(stateDir, items[1].id);
    expect(bState?.status).toBe("error");
    expect(bState?.reason).toBe("the item failed: boom");
    expect(f.ran).toEqual([items[0].id, items[2].id]);
    expect(f.reports[0].errors).toBe(1);
  });

  it("picks up a night whose process stopped and repeats no finished work", async () => {
    const f1 = fakes();
    await runShift(f1.deps, options());

    const eventsPath = path.join(runDir, "events.jsonl");
    const lines = fs.readFileSync(eventsPath, "utf8").split("\n").filter((l) => l.trim() !== "");
    lines.pop();
    fs.writeFileSync(eventsPath, lines.join("\n") + "\n");

    const f2 = fakes();
    const result = await runShift(f2.deps, options());
    expect(result.status).toBe("finished");
    if (result.status === "finished") {
      expect(result.resumed).toBe(true);
    }
    expect(f2.plans).toEqual([]);
    expect(f2.ran).toEqual([]);
    expect(f2.reports.length).toBe(0);
    const types = eventTypes();
    expect(types).toContain("process.stopped");
    expect(types).toContain("night.resume");
    expect(types[types.length - 1]).toBe("night.end");
  });
});
