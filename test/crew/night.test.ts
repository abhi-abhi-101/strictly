import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import type { WorkItem } from "../../src/types.js";
import type { Queue, NightLimits } from "../../src/crew/night.js";
import { saveQueue, loadQueue, queuePath, nightCounts, nightEndsAt, stopReason, skipItem } from "../../src/crew/night.js";
import { recordStep, finishItem, newItemState, saveItemState } from "../../src/crew/state.js";

describe("night", () => {
  let dir: string;
  let now: Date;
  let queue: Queue;

  const item = (file: string): WorkItem => ({
    id: "ratchet:noImplicitAny:" + file,
    job: "ratchet",
    flag: "noImplicitAny",
    path: file,
    strictErrors: { TS7006: 1 },
    shortcuts: [],
    sonarIssues: [],
  });

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-night-"));
    now = new Date("2026-01-05T21:00:00.000Z");
    queue = {
      night: "2026-01-05",
      startedAt: now.toISOString(),
      baseSha: "a".repeat(40),
      items: [item("lib/a.ts"), item("lib/b.ts")],
      skipped: [{ id: "shortcut:lib/c.ts", reason: "failed on two nights" }],
    };
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("saves the queue and reads it back", () => {
    saveQueue(dir, queue);
    const loaded = loadQueue(dir, "2026-01-05");
    expect(loaded).toEqual(queue);
    const missing = loadQueue(dir, "2026-01-06");
    expect(missing).toBeUndefined();
  });

  it("refuses a queue file that is broken, has the wrong shape or belongs to another night", () => {
    const qPath = queuePath(dir, "2026-01-05");
    fs.writeFileSync(qPath, "{", "utf8");
    expect(() => loadQueue(dir, "2026-01-05")).toThrow("is not valid");

    const badShape = { ...queue, baseSha: "nope" };
    fs.writeFileSync(qPath, JSON.stringify(badShape), "utf8");
    expect(() => loadQueue(dir, "2026-01-05")).toThrow("is not valid");

    fs.writeFileSync(queuePath(dir, "2026-01-07"), JSON.stringify(queue), "utf8");
    expect(() => loadQueue(dir, "2026-01-07")).toThrow("belongs to 2026-01-05");
  });

  it("counts the items by how they ended and adds up the model requests", () => {
    const itemA = queue.items[0];
    const itemB = queue.items[1];
    const itemC = item("lib/c.ts");

    let stA = newItemState("2026-01-05", itemA, 1, now);
    stA = recordStep(dir, stA, "fix", { status: "proved", tier: "A", rounds: [{ purpose: "first", tier: "A" }], requests: 7, daily: false }, now);
    finishItem(dir, stA, "merged", undefined, now);

    const stB = saveItemState(dir, newItemState("2026-01-05", itemB, 1, now), now);
    finishItem(dir, stB, "issue", "failed", now);

    saveItemState(dir, newItemState("2026-01-05", itemC, 1, now), now);

    const ids = [itemA.id, itemB.id, itemC.id, "ratchet:noImplicitAny:lib/d.ts"];
    const counts = nightCounts(dir, ids);
    expect(counts).toEqual({
      open: 2,
      merged: 1,
      needsHuman: 0,
      issues: 1,
      skipped: 0,
      errors: 0,
      modelRequests: 7,
      dailyLimit: false,
    });
  });

  it("notices when Tirion stopped at the daily limit", () => {
    const itemA = queue.items[0];
    let stA = newItemState("2026-01-05", itemA, 1, now);
    stA = recordStep(dir, stA, "fix", { status: "tirion-failed", rounds: [], requests: 0, stopKind: "rate_limited", daily: true }, now);
    finishItem(dir, stA, "error", "rate limit", now);

    const counts = nightCounts(dir, [itemA.id]);
    expect(counts.dailyLimit).toBe(true);
  });

  it("gives the first reason to stop, in order", () => {
    const limits: NightLimits = {
      endsAt: new Date(now.getTime() + 3600000),
      nightHours: 8,
      maxModelRequestsPerNight: 700,
    };
    const countsZero = nightCounts(dir, []);
    expect(stopReason(dir, now, limits, countsZero)).toBeUndefined();

    const atEnds = new Date(now.getTime() + 3600000);
    expect(stopReason(dir, atEnds, limits, countsZero)).toBe("the night's 8 hours are over");

    const countsLimit = { ...countsZero, modelRequests: 700 };
    expect(stopReason(dir, now, limits, countsLimit)).toBe("the night's cap of 700 model requests is reached");

    const limitsNoCap: NightLimits = {
      endsAt: new Date(now.getTime() + 3600000),
      nightHours: 8,
      maxModelRequestsPerNight: 0,
    };
    const countsHuge = { ...countsZero, modelRequests: 5000 };
    expect(stopReason(dir, now, limitsNoCap, countsHuge)).toBeUndefined();

    const countsDaily = { ...countsZero, dailyLimit: true };
    expect(stopReason(dir, now, limits, countsDaily)).toBe("every model reached its daily request limit");

    fs.writeFileSync(path.join(dir, "STOP"), "", "utf8");
    expect(stopReason(dir, now, limits, countsDaily)).toBe("a STOP file asked the night to stop");
  });

  it("ends the night after its hours, counted from when it began", () => {
    expect(nightEndsAt("2026-01-05T21:00:00.000Z", 8).toISOString()).toBe("2026-01-06T05:00:00.000Z");
  });

  it("skips an item once and leaves a finished one alone", () => {
    const itemA = queue.items[0];
    const stSkipped = skipItem(dir, "2026-01-05", itemA, "skip reason", now);
    expect(stSkipped.status).toBe("skipped");
    expect(stSkipped.reason).toBe("skip reason");

    const stSkippedAgain = skipItem(dir, "2026-01-05", itemA, "another reason", now);
    expect(stSkippedAgain.reason).toBe("skip reason");

    const itemB = queue.items[1];
    const stB = saveItemState(dir, newItemState("2026-01-05", itemB, 1, now), now);
    finishItem(dir, stB, "merged", undefined, now);

    const stMerged = skipItem(dir, "2026-01-05", itemB, "skip reason", now);
    expect(stMerged.status).toBe("merged");
  });
});
