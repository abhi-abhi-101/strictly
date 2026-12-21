import { z } from "zod";
import type { WorkItem } from "../types.js";

export type Lane = "ratchet:noImplicitAny" | "ratchet:strictNullChecks" | "shortcut" | "sonar";

export const DEFAULT_LANES: readonly { lane: Lane; weight: number }[] = [
  { lane: "ratchet:noImplicitAny", weight: 2 },
  { lane: "shortcut", weight: 1 },
  { lane: "sonar", weight: 1 },
  { lane: "ratchet:strictNullChecks", weight: 1 },
];

export function laneOf(item: WorkItem): Lane | undefined {
  if (item.job === "ratchet" && item.flag) {
    return item.flag === "strictNullChecks" ? "ratchet:strictNullChecks" : "ratchet:noImplicitAny";
  }
  if (item.job === "shortcut" || item.job === "sonar") {
    return item.job;
  }
  return undefined;
}

export type Skipped = { id: string; reason: string };

export type PlanOptions = {
  maxItems: number;
  lanes?: readonly { lane: Lane; weight: number }[];
  failedNights?: Readonly<Record<string, number>>;
  skipAfterFailures?: number;
};

export type Plan = {
  queue: WorkItem[];
  skipped: Skipped[];
};

export function planQueue(items: readonly WorkItem[], options: PlanOptions): Plan {
  const lanes = options.lanes ?? DEFAULT_LANES;
  const limit = options.skipAfterFailures ?? 2;
  const failedNights = options.failedNights ?? {};

  const laneMap = new Map<Lane, WorkItem[]>();
  for (const l of lanes) {
    laneMap.set(l.lane, []);
  }

  const step2Skipped: Skipped[] = [];
  const takenPaths = new Set<string>();

  for (const item of items) {
    const lane = laneOf(item);
    const list = lane === undefined ? undefined : laneMap.get(lane);
    if (list === undefined) {
      step2Skipped.push({ id: item.id, reason: "no lane for job " + item.job });
      continue;
    }
    const failures = failedNights[item.id] ?? 0;
    if (failures >= limit) {
      step2Skipped.push({ id: item.id, reason: "failed on " + failures + " earlier nights" });
      continue;
    }
    if (takenPaths.has(item.path)) {
      step2Skipped.push({ id: item.id, reason: "another item already works on " + item.path + " tonight" });
      continue;
    }
    takenPaths.add(item.path);
    list.push(item);
  }

  const interleaved: WorkItem[] = [];
  let hasMore = true;
  while (hasMore) {
    hasMore = false;
    for (const l of lanes) {
      const list = laneMap.get(l.lane);
      if (list && list.length > 0) {
        hasMore = true;
        const taken = list.splice(0, l.weight);
        interleaved.push(...taken);
      }
    }
  }

  const maxItems = options.maxItems;
  const queue: WorkItem[] = [];
  const capSkipped: Skipped[] = [];

  for (let i = 0; i < interleaved.length; i++) {
    const item = interleaved[i];
    if (i < maxItems) {
      queue.push(item);
    } else {
      capSkipped.push({ id: item.id, reason: "over the night's cap of " + maxItems + " items" });
    }
  }

  return {
    queue,
    skipped: [...step2Skipped, ...capSkipped],
  };
}

const proposalSchema = z.object({
  order: z.array(z.string()),
  hints: z.record(z.string(), z.string()).optional(),
});

export type Proposal = {
  queue: WorkItem[];
  hints: Record<string, string>;
  used: boolean;
  reason: string;
};

function refuse(queue: readonly WorkItem[], reason: string): Proposal {
  return { queue: [...queue], hints: {}, used: false, reason };
}

export function applyProposal(queue: readonly WorkItem[], proposal: unknown): Proposal {
  const parsed = proposalSchema.safeParse(proposal);
  if (!parsed.success) {
    return refuse(queue, "the proposal does not match the expected shape");
  }

  const { order, hints } = parsed.data;
  const queueIds = new Set(queue.map((item) => item.id));

  if (order.length !== queue.length) {
    return refuse(queue, "the proposal is not a reordering of the queue");
  }

  const orderSet = new Set(order);
  if (orderSet.size !== queue.length) {
    return refuse(queue, "the proposal is not a reordering of the queue");
  }

  for (const id of order) {
    if (!queueIds.has(id)) {
      return refuse(queue, "the proposal is not a reordering of the queue");
    }
  }

  const hintObj = hints ?? {};
  for (const [key, val] of Object.entries(hintObj)) {
    if (!queueIds.has(key) || val.length > 600) {
      return refuse(queue, "a hint names an unknown item or is longer than 600 characters");
    }
  }

  const idMap = new Map(queue.map((item) => [item.id, item]));
  const reordered = order.flatMap((id) => {
    const item = idMap.get(id);
    return item === undefined ? [] : [item];
  });

  return {
    queue: reordered,
    hints: hintObj,
    used: true,
    reason: "the proposal reorders the queue",
  };
}
