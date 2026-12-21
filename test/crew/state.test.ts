import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import type { WorkItem } from "../../src/types.js";
import type { ItemState } from "../../src/crew/state.js";
import { sha256Hex } from "../../src/util/hash.js";
import type { AgentWorkflowCheckpoint } from "@future-agi/omega-core";
import {
  writeJsonAtomic,
  stateFileBase,
  itemStatePath,
  newItemState,
  saveItemState,
  readItemState,
  recordStep,
  finishItem,
  isCheckpoint,
  saveCheckpoint,
  loadCheckpoint,
  firstUnsavedStep,
  acquireLock,
  releaseLock,
  processAlive,
  stopRequested,
} from "../../src/crew/state.js";

describe("crew state", () => {
  let tmpDir: string;
  const item: WorkItem = {
    id: "ratchet:noImplicitAny:lib/a.ts",
    job: "ratchet",
    flag: "noImplicitAny",
    path: "lib/a.ts",
    strictErrors: { TS7006: 2 },
    shortcuts: [],
    sonarIssues: [],
  };
  const now = new Date("2026-01-05T21:00:00.000Z");
  const checkpoint = (): AgentWorkflowCheckpoint => ({
    id: "ck-1",
    phase: "after_superstep",
    superstep: 3,
    createdAt: now.toISOString(),
    completedNodeIds: ["input", "survey", "brief"],
    scheduledNodeIds: ["fix"],
    matchedEdgeIds: [],
    nextNodeIds: ["fix"],
    state: { item: "a" },
  });

  const mustRead = (dir: string, id: string): ItemState => {
    const st = readItemState(dir, id);
    if (!st) {
      throw new Error("no item state for " + id);
    }
    return st;
  };

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-state-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("writes JSON atomically into new folders with a trailing newline", () => {
    const filePath = path.join(tmpDir, "sub", "dir", "file.json");
    writeJsonAtomic(filePath, { foo: "bar" });
    const content = fs.readFileSync(filePath, "utf-8");
    expect(content).toBe('{\n  "foo": "bar"\n}\n');
    const files = fs.readdirSync(path.dirname(filePath));
    const tmpFiles = files.filter((f) => f.endsWith(".tmp"));
    expect(tmpFiles.length).toBe(0);
  });

  it("gives ids that differ only in replaced characters different file names", () => {
    const id1 = "shortcut:lib/a.ts";
    const id2 = "shortcut:lib_a.ts";
    const base1 = stateFileBase(id1);
    const base2 = stateFileBase(id2);
    expect(base1).not.toBe(base2);
    expect(stateFileBase("ratchet:noImplicitAny:lib/a.ts")).toBe(
      "ratchet_noImplicitAny_lib_a.ts-" + sha256Hex("ratchet:noImplicitAny:lib/a.ts").slice(0, 8)
    );
  });

  it("saves, reads and updates an item state", () => {
    const state = newItemState("night-1", item, 1, now);
    saveItemState(tmpDir, state, now);
    const read1 = mustRead(tmpDir, item.id);
    expect(read1.night).toBe("night-1");
    expect(read1.id).toBe(item.id);
    expect(read1.attempt).toBe(1);
    expect(read1.item).toEqual(item);

    const recorded = recordStep(tmpDir, read1, "survey", { baseSha: "abc" }, now);
    expect(recorded.steps.survey).toEqual({ baseSha: "abc" });

    const read2 = mustRead(tmpDir, item.id);
    expect(read2.steps.survey).toEqual({ baseSha: "abc" });

    const finished = finishItem(tmpDir, read2, "needs_human", "tier B needs review", now);
    expect(finished.status).toBe("needs_human");
    expect(finished.reason).toBe("tier B needs review");

    const read3 = mustRead(tmpDir, item.id);
    expect(read3.status).toBe("needs_human");
    expect(read3.reason).toBe("tier B needs review");
  });

  it("rejects a state file with the wrong shape, broken JSON or another item's id", () => {
    expect(readItemState(tmpDir, "missing")).toBeUndefined();

    const file = path.join(tmpDir, "items", stateFileBase(item.id) + ".json");
    writeJsonAtomic(file, { not: "valid" });
    expect(() => readItemState(tmpDir, item.id)).toThrowError(/is not valid/);

    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "invalid-json{{{", "utf-8");
    expect(() => readItemState(tmpDir, item.id)).toThrowError(/is not valid/);

    writeJsonAtomic(itemStatePath(tmpDir, "other:id"), newItemState("night-1", item, 1, now));
    expect(() => readItemState(tmpDir, "other:id")).toThrowError(/belongs to/);
  });

  it("recognises a full checkpoint and rejects broken ones", () => {
    const valid = checkpoint();
    expect(isCheckpoint(valid)).toBe(true);

    const withFingerprint = { ...valid, graphFingerprint: "g" };
    expect(isCheckpoint(withFingerprint)).toBe(true);

    expect(isCheckpoint(null)).toBe(false);
    expect(isCheckpoint([])).toBe(false);

    const missingNext: Record<string, unknown> = { ...valid };
    delete missingNext.nextNodeIds;
    expect(isCheckpoint(missingNext)).toBe(false);

    const invalidPhase = { ...valid, phase: "done" };
    expect(isCheckpoint(invalidPhase)).toBe(false);

    const invalidCompletedIds = { ...valid, completedNodeIds: [1] };
    expect(isCheckpoint(invalidCompletedIds)).toBe(false);

    const nullState = { ...valid, state: null };
    expect(isCheckpoint(nullState)).toBe(false);
  });

  it("saves and loads a checkpoint, and rejects an invalid one", () => {
    const ck = checkpoint();
    saveCheckpoint(tmpDir, ck.id, ck);
    const loaded = loadCheckpoint(tmpDir, ck.id);
    expect(loaded).toEqual(ck);

    expect(loadCheckpoint(tmpDir, "nonexistent")).toBeUndefined();

    const ckFile = path.join(tmpDir, "items", stateFileBase("bad") + ".ckpt.json");
    writeJsonAtomic(ckFile, {});
    expect(() => loadCheckpoint(tmpDir, "bad")).toThrowError(/is not valid/);
  });

  it("finds the first step that was not saved", () => {
    expect(firstUnsavedStep([])).toBe(1);
    expect(firstUnsavedStep(["input", "survey", "brief"])).toBe(3);
    expect(firstUnsavedStep(["survey", "brief", "fix", "prove", "gate", "promote"])).toBeUndefined();
  });

  it("takes the lock when it is free, stale or unreadable, but not while its holder runs", () => {
    const res1 = acquireLock(tmpDir, "night-1", now);
    expect(res1.ok).toBe(true);
    if (res1.ok) {
      expect(res1.previous).toBeUndefined();
    }

    releaseLock(tmpDir);

    const lockFile = path.join(tmpDir, "shift.lock");
    writeJsonAtomic(lockFile, { pid: 999999, night: "night-old", startedAt: now.toISOString() });

    const res2 = acquireLock(tmpDir, "night-2", now, () => false);
    expect(res2.ok).toBe(true);
    if (res2.ok) {
      expect(res2.previous?.pid).toBe(999999);
    }

    releaseLock(tmpDir);
    writeJsonAtomic(lockFile, { pid: 999999, night: "night-old", startedAt: now.toISOString() });
    const res3 = acquireLock(tmpDir, "night-3", now, () => true);
    expect(res3.ok).toBe(false);
    if (!res3.ok) {
      expect(res3.holder.pid).toBe(999999);
    }

    releaseLock(tmpDir);
    fs.writeFileSync(lockFile, "not json", "utf-8");
    const res4 = acquireLock(tmpDir, "night-4", now);
    expect(res4.ok).toBe(true);
    if (res4.ok) {
      expect(res4.previous).toBeUndefined();
    }
  });

  it("releases only its own lock", () => {
    const lockFile = path.join(tmpDir, "shift.lock");
    acquireLock(tmpDir, "night-1", now);
    expect(fs.existsSync(lockFile)).toBe(true);

    releaseLock(tmpDir);
    expect(fs.existsSync(lockFile)).toBe(false);

    writeJsonAtomic(lockFile, { pid: 999999, night: "night-old", startedAt: now.toISOString() });
    releaseLock(tmpDir);
    expect(fs.existsSync(lockFile)).toBe(true);
  });

  it("tells a running process from one that has exited", () => {
    expect(processAlive(process.pid)).toBe(true);
    expect(processAlive(spawnSync(process.execPath, ["-e", ""]).pid)).toBe(false);
  });

  it("notices the STOP file", () => {
    expect(stopRequested(tmpDir)).toBe(false);
    fs.writeFileSync(path.join(tmpDir, "STOP"), "", "utf-8");
    expect(stopRequested(tmpDir)).toBe(true);
  });
});
