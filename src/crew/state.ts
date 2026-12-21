import * as fs from "node:fs";
import * as path from "node:path";
import { z } from "zod";
import type { WorkItem, ItemStatus } from "../types.js";
import { itemFileName } from "../migrate/migrator.js";
import { sha256Hex } from "../util/hash.js";
import type { AgentWorkflowCheckpoint } from "@future-agi/omega-core";

export const ITEM_STEPS = ["survey", "brief", "fix", "prove", "gate", "promote"] as const;
export type ItemStep = (typeof ITEM_STEPS)[number];

export const WorkItemSchema = z.object({
  id: z.string(),
  job: z.enum(["shortcut", "ratchet", "sonar", "types"]),
  flag: z.enum(["noImplicitAny", "strictNullChecks"]).optional(),
  path: z.string(),
  strictErrors: z.record(z.string(), z.number()),
  diagnostics: z.array(z.string()).optional(),
  shortcuts: z.array(
    z.object({
      kind: z.string(),
      line: z.number().int(),
      ageDays: z.number(),
    })
  ),
  sonarIssues: z.array(
    z.object({
      key: z.string(),
      rule: z.string(),
      line: z.number().int().optional(),
      message: z.string(),
      severity: z.string(),
      type: z.string(),
    })
  ),
});

export const ItemStateSchema = z.object({
  night: z.string().min(1),
  id: z.string().min(1),
  attempt: z.number().int().positive(),
  item: WorkItemSchema,
  startedAt: z.string(),
  updatedAt: z.string(),
  steps: z.object({
    survey: z.unknown().optional(),
    brief: z.unknown().optional(),
    fix: z.unknown().optional(),
    prove: z.unknown().optional(),
    gate: z.unknown().optional(),
    promote: z.unknown().optional(),
  }),
  status: z.enum(["merged", "needs_human", "issue", "skipped", "error"]).optional(),
  reason: z.string().optional(),
});

export type ItemState = z.infer<typeof ItemStateSchema>;

export function stateFileBase(id: string): string {
  return itemFileName(id) + "-" + sha256Hex(id).slice(0, 8);
}

export function itemStatePath(stateDir: string, id: string): string {
  return path.join(stateDir, "items", stateFileBase(id) + ".json");
}

export function checkpointPath(stateDir: string, id: string): string {
  return path.join(stateDir, "items", stateFileBase(id) + ".ckpt.json");
}

export function writeJsonAtomic(file: string, value: unknown): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmpFile = file + "." + process.pid + ".tmp";
  fs.writeFileSync(tmpFile, JSON.stringify(value, null, 2) + "\n", "utf-8");
  fs.renameSync(tmpFile, file);
}

export function newItemState(night: string, item: WorkItem, attempt: number, now: Date): ItemState {
  const timestamp = now.toISOString();
  return {
    night,
    id: item.id,
    attempt,
    item,
    startedAt: timestamp,
    updatedAt: timestamp,
    steps: {},
  };
}

export function readItemState(stateDir: string, id: string): ItemState | undefined {
  const file = itemStatePath(stateDir, id);
  if (!fs.existsSync(file)) {
    return undefined;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf-8"));
  } catch (err: unknown) {
    throw new Error("item state " + file + " is not valid: " + (err instanceof Error ? err.message : String(err)), { cause: err });
  }
  const parsed = ItemStateSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error("item state " + file + " is not valid: " + parsed.error.message);
  }
  if (parsed.data.id !== id) {
    throw new Error("item state " + file + " belongs to " + parsed.data.id);
  }
  return parsed.data;
}

export function saveItemState(stateDir: string, state: ItemState, now: Date): ItemState {
  const updated: ItemState = {
    ...state,
    updatedAt: now.toISOString(),
  };
  const file = itemStatePath(stateDir, state.id);
  writeJsonAtomic(file, updated);
  return updated;
}

export function recordStep(
  stateDir: string,
  state: ItemState,
  step: ItemStep,
  output: unknown,
  now: Date
): ItemState {
  const updated: ItemState = {
    ...state,
    steps: {
      ...state.steps,
      [step]: output,
    },
  };
  return saveItemState(stateDir, updated, now);
}

export function finishItem(
  stateDir: string,
  state: ItemState,
  status: ItemStatus,
  reason: string | undefined,
  now: Date
): ItemState {
  const updated: ItemState = {
    ...state,
    status,
    ...(reason !== undefined ? { reason } : {}),
  };
  return saveItemState(stateDir, updated, now);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isCheckpoint(value: unknown): value is AgentWorkflowCheckpoint {
  if (!isRecord(value)) {
    return false;
  }
  if (typeof value.id !== "string") {
    return false;
  }
  if (
    value.phase !== "after_superstep" &&
    value.phase !== "waiting" &&
    value.phase !== "failed" &&
    value.phase !== "finished"
  ) {
    return false;
  }
  if (typeof value.superstep !== "number" || !Number.isFinite(value.superstep)) {
    return false;
  }
  if (typeof value.createdAt !== "string") {
    return false;
  }
  if (!isStringArray(value.completedNodeIds)) {
    return false;
  }
  if (!isStringArray(value.scheduledNodeIds)) {
    return false;
  }
  if (!isStringArray(value.matchedEdgeIds)) {
    return false;
  }
  if (!isStringArray(value.nextNodeIds)) {
    return false;
  }
  if (!isRecord(value.state)) {
    return false;
  }
  if (value.graphFingerprint !== undefined && typeof value.graphFingerprint !== "string") {
    return false;
  }
  return true;
}

export function saveCheckpoint(stateDir: string, id: string, checkpoint: AgentWorkflowCheckpoint): void {
  const file = checkpointPath(stateDir, id);
  writeJsonAtomic(file, checkpoint);
}

export function loadCheckpoint(stateDir: string, id: string): AgentWorkflowCheckpoint | undefined {
  const file = checkpointPath(stateDir, id);
  if (!fs.existsSync(file)) {
    return undefined;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf-8"));
  } catch (err) {
    throw new Error("checkpoint " + file + " is not valid", { cause: err });
  }
  if (!isCheckpoint(raw)) {
    throw new Error("checkpoint " + file + " is not valid");
  }
  return raw;
}

export function firstUnsavedStep(completedNodeIds: readonly string[]): number | undefined {
  for (let i = 0; i < ITEM_STEPS.length; i++) {
    const stepName = ITEM_STEPS[i];
    if (!completedNodeIds.includes(stepName)) {
      return i + 1;
    }
  }
  return undefined;
}

const LockSchema = z.object({
  pid: z.number().int(),
  night: z.string(),
  startedAt: z.string(),
});

export type LockInfo = z.infer<typeof LockSchema>;

export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    if (err instanceof Error && "code" in err && err.code === "EPERM") {
      return true;
    }
    return false;
  }
}

export type LockResult =
  | { ok: true; previous: LockInfo | undefined }
  | { ok: false; holder: LockInfo };

function readLock(lockFile: string): LockInfo | undefined {
  try {
    const existingRaw = fs.readFileSync(lockFile, "utf-8");
    const parsedExisting = JSON.parse(existingRaw);
    const parsedLock = LockSchema.safeParse(parsedExisting);
    if (!parsedLock.success) {
      return undefined;
    }
    return parsedLock.data;
  } catch {
    return undefined;
  }
}

export function acquireLock(
  stateDir: string,
  night: string,
  now: Date,
  isAlive: (pid: number) => boolean = processAlive
): LockResult {
  const lockFile = path.join(stateDir, "shift.lock");
  fs.mkdirSync(stateDir, { recursive: true });
  const lockInfo: LockInfo = {
    pid: process.pid,
    night,
    startedAt: now.toISOString(),
  };
  const content = JSON.stringify(lockInfo, null, 2) + "\n";

  try {
    fs.writeFileSync(lockFile, content, { flag: "wx", encoding: "utf-8" });
    return { ok: true, previous: undefined };
  } catch (err: unknown) {
    if (!(err instanceof Error) || !("code" in err) || err.code !== "EEXIST") {
      throw err;
    }
  }

  const holder = readLock(lockFile);
  if (holder === undefined) {
    writeJsonAtomic(lockFile, lockInfo);
    return { ok: true, previous: undefined };
  }

  if (holder.pid !== process.pid && isAlive(holder.pid)) {
    return { ok: false, holder };
  }

  writeJsonAtomic(lockFile, lockInfo);
  return { ok: true, previous: holder };
}

export function releaseLock(stateDir: string): void {
  const lockFile = path.join(stateDir, "shift.lock");
  const holder = readLock(lockFile);
  if (holder !== undefined && holder.pid === process.pid) {
    fs.rmSync(lockFile, { force: true });
  }
}

export function stopRequested(stateDir: string): boolean {
  const stopFile = path.join(stateDir, "STOP");
  return fs.existsSync(stopFile);
}
