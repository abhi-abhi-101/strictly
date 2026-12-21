import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { WorkItemSchema, readItemState, newItemState, saveItemState, finishItem, stopRequested, writeJsonAtomic, type ItemState } from "./state.js";
import type { WorkItem } from "../types.js";
import { FixOutputSchema } from "./item-steps.js";

export const QueueSchema = z.object({
  night: z.string().min(1),
  startedAt: z.string().min(1),
  baseSha: z.string().regex(/^[0-9a-f]{40}$/),
  items: z.array(WorkItemSchema),
  skipped: z.array(z.object({ id: z.string(), reason: z.string() })),
});

export type Queue = z.infer<typeof QueueSchema>;

export function queuePath(stateDir: string, night: string): string {
  return path.join(stateDir, "queue-" + night + ".json");
}

export function saveQueue(stateDir: string, queue: Queue): void {
  writeJsonAtomic(queuePath(stateDir, queue.night), queue);
}

export function loadQueue(stateDir: string, night: string): Queue | undefined {
  const file = queuePath(stateDir, night);
  if (!fs.existsSync(file)) {
    return undefined;
  }
  let value: unknown;
  try {
    value = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error("queue file " + file + " is not valid", { cause: err });
  }
  const parsed = QueueSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error("queue file " + file + " is not valid", { cause: parsed.error });
  }
  if (parsed.data.night !== night) {
    throw new Error("queue file " + file + " belongs to " + parsed.data.night);
  }
  return parsed.data;
}

export type NightCounts = {
  open: number;
  merged: number;
  needsHuman: number;
  issues: number;
  skipped: number;
  errors: number;
  modelRequests: number;
  dailyLimit: boolean;
};

export function nightCounts(stateDir: string, ids: readonly string[]): NightCounts {
  const counts: NightCounts = {
    open: 0,
    merged: 0,
    needsHuman: 0,
    issues: 0,
    skipped: 0,
    errors: 0,
    modelRequests: 0,
    dailyLimit: false,
  };

  for (const id of ids) {
    const state = readItemState(stateDir, id);
    switch (state?.status) {
      case undefined:
        counts.open++;
        break;
      case "merged":
        counts.merged++;
        break;
      case "needs_human":
        counts.needsHuman++;
        break;
      case "issue":
        counts.issues++;
        break;
      case "skipped":
        counts.skipped++;
        break;
      case "error":
        counts.errors++;
        break;
    }

    if (state) {
      const fix = FixOutputSchema.safeParse(state.steps.fix);
      if (fix.success) {
        counts.modelRequests += fix.data.requests;
        if (fix.data.status === "tirion-failed" && fix.data.daily) {
          counts.dailyLimit = true;
        }
      }
    }
  }

  return counts;
}

export type NightLimits = {
  endsAt: Date;
  nightHours: number;
  maxModelRequestsPerNight: number;
};

export function nightEndsAt(startedAt: string, nightHours: number): Date {
  return new Date(Date.parse(startedAt) + nightHours * 3600000);
}

export function stopReason(
  stateDir: string,
  now: Date,
  limits: NightLimits,
  counts: NightCounts
): string | undefined {
  if (stopRequested(stateDir)) {
    return "a STOP file asked the night to stop";
  }
  if (now.getTime() >= limits.endsAt.getTime()) {
    return "the night's " + limits.nightHours + " hours are over";
  }
  if (counts.dailyLimit) {
    return "every model reached its daily request limit";
  }
  if (limits.maxModelRequestsPerNight > 0 && counts.modelRequests >= limits.maxModelRequestsPerNight) {
    return "the night's cap of " + limits.maxModelRequestsPerNight + " model requests is reached";
  }
  return undefined;
}

export function skipItem(
  stateDir: string,
  night: string,
  item: WorkItem,
  reason: string,
  now: Date
): ItemState {
  const state = readItemState(stateDir, item.id) ?? saveItemState(stateDir, newItemState(night, item, 1, now), now);
  if (state.status) {
    return state;
  }
  return finishItem(stateDir, state, "skipped", reason, now);
}
