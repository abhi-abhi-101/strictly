import fs from "node:fs";
import path from "node:path";
import {
  runOmegaDurableTaskEpoch,
  replayOmegaDurableTaskEpoch,
  SqliteOmegaDurableTaskJournalStore,
  type JsonValue,
} from "@future-agi/omega-core";
import type { WorkItem, ItemStatus } from "../types.js";
import type { Skipped } from "../plan/planner.js";
import type { RunLog } from "../log/runlog.js";
import {
  acquireLock,
  releaseLock,
  readItemState,
  newItemState,
  saveItemState,
  finishItem,
  type LockInfo,
} from "./state.js";
import {
  saveQueue,
  loadQueue,
  nightCounts,
  nightEndsAt,
  stopReason,
  skipItem,
  type Queue,
  type NightCounts,
} from "./night.js";

export type ShiftPlan = {
  baseSha: string;
  items: WorkItem[];
  skipped: Skipped[];
};

export type ShiftDeps = {
  plan: () => Promise<ShiftPlan>;
  runItem: (item: WorkItem) => Promise<ItemStatus | undefined>;
  report: (night: string, counts: NightCounts) => Promise<string>;
  sleep: (ms: number) => Promise<void>;
  now: () => Date;
};

export type ShiftOptions = {
  night: string;
  stateDir: string;
  journalFile: string;
  log: RunLog;
  nightHours: number;
  untouchedHours: number;
  maxModelRequestsPerNight: number;
  paceSeconds: number;
  heartbeatMs?: number;
  isAlive?: (pid: number) => boolean;
};

export type ShiftResult =
  | { status: "refused"; holder: LockInfo }
  | {
      status: "finished";
      resumed: boolean;
      tookOver: boolean;
      counts: NightCounts;
      reportedTo: string | undefined;
    };

export function countsText(counts: NightCounts): string {
  return (
    counts.merged +
    " merged, " +
    counts.needsHuman +
    " for a person, " +
    counts.issues +
    " issues, " +
    counts.skipped +
    " skipped, " +
    counts.errors +
    " errors, " +
    counts.modelRequests +
    " model requests"
  );
}

type NightRun = {
  deps: ShiftDeps;
  options: ShiftOptions;
  journal: SqliteOmegaDurableTaskJournalStore;
  taskId: string;
  tookOver: boolean;
};

type ItemsRun = NightRun & {
  queue: Queue;
  ids: string[];
  endsAt: Date;
  itemsRun: number;
  untouchedLogged: boolean;
  reportedTo: string | undefined;
};

function startNight(
  options: ShiftOptions,
  previous: LockInfo | undefined
): { resumed: boolean; tookOver: boolean } {
  const last = options.log.lastEvent;
  const resumed = last !== undefined && last.type !== "night.end";
  const tookOver = previous !== undefined;

  if (resumed) {
    options.log.processStopped(last.ts);
    options.log.append({
      role: "supervisor",
      type: "night.resume",
      text: "night " + options.night + " picked up again",
    });
  } else {
    options.log.append({
      role: "supervisor",
      type: "night.start",
      text: "night " + options.night + " starts",
    });
  }

  if (previous !== undefined) {
    options.log.append({
      role: "supervisor",
      type: "auto-restart",
      text: "took over from process " + previous.pid + ", which had stopped",
    });
  }

  options.log.startHeartbeat(options.heartbeatMs);
  return { resumed, tookOver };
}

function failedSteps(receipt: Awaited<ReturnType<typeof runOmegaDurableTaskEpoch>>): string {
  return receipt.steps
    .filter((step) => step.status === "failed")
    .map((step) => step.error ?? step.stepId)
    .join("; ");
}

async function runPlanEpoch(run: NightRun): Promise<void> {
  const epochId = run.options.night + ":plan";
  const handler = async () => {
    const existing = loadQueue(run.options.stateDir, run.options.night);
    if (existing) {
      return { result: { items: existing.items.length } };
    }
    const plan = await run.deps.plan();
    saveQueue(run.options.stateDir, {
      night: run.options.night,
      startedAt: run.deps.now().toISOString(),
      baseSha: plan.baseSha,
      items: plan.items,
      skipped: plan.skipped,
    });
    run.options.log.append({
      role: "planner",
      type: "note",
      text:
        "queue of " +
        plan.items.length +
        " items at " +
        plan.baseSha.slice(0, 7) +
        ", " +
        plan.skipped.length +
        " set aside",
    });
    return { result: { items: plan.items.length } };
  };

  const steps = [
    {
      stepId: "plan",
      stepKind: "activity" as const,
      handler,
    },
  ];

  const receipt = await runOmegaDurableTaskEpoch({
    taskId: run.taskId,
    epochId,
    journal: run.journal,
    steps,
    takeOverStepIds: run.tookOver ? ["plan"] : undefined,
  });

  if (receipt.status === "failed") {
    throw new Error("the plan epoch failed: " + failedSteps(receipt));
  }
}

function noteUntouched(run: ItemsRun): void {
  if (!run.untouchedLogged) {
    const started = Date.parse(run.queue.startedAt);
    const nowMs = run.deps.now().getTime();
    if (nowMs - started >= run.options.untouchedHours * 3600000) {
      run.options.log.append({
        role: "supervisor",
        type: "untouched.reached",
        text:
          "the crew has run " +
          run.options.untouchedHours +
          " hours without a person",
      });
      run.untouchedLogged = true;
    }
  }
}

async function itemStep(run: ItemsRun, item: WorkItem): Promise<JsonValue> {
  const existing = readItemState(run.options.stateDir, item.id);
  if (existing?.status) {
    return { id: item.id, status: existing.status };
  }

  const counts = nightCounts(run.options.stateDir, run.ids);
  const reason = stopReason(
    run.options.stateDir,
    run.deps.now(),
    {
      endsAt: run.endsAt,
      nightHours: run.options.nightHours,
      maxModelRequestsPerNight: run.options.maxModelRequestsPerNight,
    },
    counts
  );

  if (reason) {
    skipItem(run.options.stateDir, run.options.night, item, reason, run.deps.now());
    run.options.log.append({
      role: "supervisor",
      type: "note",
      text: item.id + " skipped: " + reason,
      item: item.id,
    });
    return { id: item.id, status: "skipped" };
  }

  noteUntouched(run);

  if (run.itemsRun > 0 && run.options.paceSeconds > 0) {
    await run.deps.sleep(run.options.paceSeconds * 1000);
  }
  run.itemsRun += 1;

  if (!existing) {
    saveItemState(
      run.options.stateDir,
      newItemState(run.options.night, item, 1, run.deps.now()),
      run.deps.now()
    );
  }

  try {
    const status = await run.deps.runItem(item);
    return { id: item.id, status: status ?? "unfinished" };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const state = readItemState(run.options.stateDir, item.id);
    if (state && !state.status) {
      finishItem(
        run.options.stateDir,
        state,
        "error",
        "the item failed: " + message,
        run.deps.now()
      );
    }
    run.options.log.append({
      role: "supervisor",
      type: "note",
      text: item.id + " failed: " + message,
      item: item.id,
    });
    return { id: item.id, status: "error" };
  }
}

async function reportStep(run: ItemsRun): Promise<JsonValue> {
  noteUntouched(run);
  const counts = nightCounts(run.options.stateDir, run.ids);
  const where = await run.deps.report(run.options.night, counts);
  run.options.log.append({
    role: "reporter",
    type: "report.sent",
    text: "morning report sent: " + where,
  });
  run.reportedTo = where;
  return { report: where };
}

async function takeOverIds(
  run: NightRun,
  epochId: string,
  stepIds: string[]
): Promise<string[] | undefined> {
  if (!run.tookOver) {
    return undefined;
  }
  try {
    const replay = await replayOmegaDurableTaskEpoch({
      taskId: run.taskId,
      epochId,
      journal: run.journal,
      expectedStepIds: stepIds,
    });
    return replay.steps
      .filter((s) => s.status === "failed")
      .map((s) => s.stepId);
  } catch {
    return [];
  }
}

async function runItemsEpoch(run: ItemsRun): Promise<void> {
  const epochId = run.options.night + ":items";
  const steps = [
    ...run.queue.items.map((item) => ({
      stepId: "item:" + item.id,
      stepKind: "activity" as const,
      handler: async () => ({ result: await itemStep(run, item) }),
    })),
    {
      stepId: "report",
      stepKind: "activity" as const,
      handler: async () => ({ result: await reportStep(run) }),
    },
  ];
  const stepIds = steps.map((step) => step.stepId);

  const takeOverStepIds = await takeOverIds(run, epochId, stepIds);

  const receipt = await runOmegaDurableTaskEpoch({
    taskId: run.taskId,
    epochId,
    journal: run.journal,
    steps,
    takeOverStepIds,
  });

  if (receipt.status === "failed") {
    throw new Error("the items epoch failed: " + failedSteps(receipt));
  }
}

export async function runShift(
  deps: ShiftDeps,
  options: ShiftOptions
): Promise<ShiftResult> {
  const lock = acquireLock(
    options.stateDir,
    options.night,
    deps.now(),
    options.isAlive
  );
  if (!lock.ok) {
    return { status: "refused", holder: lock.holder };
  }

  try {
    const { resumed, tookOver } = startNight(options, lock.previous);

    fs.mkdirSync(path.dirname(options.journalFile), { recursive: true });
    const journal = await SqliteOmegaDurableTaskJournalStore.open(
      options.journalFile
    );

    try {
      const night: NightRun = {
        deps,
        options,
        journal,
        taskId: "strictly:" + options.night,
        tookOver,
      };

      await runPlanEpoch(night);

      const queue = loadQueue(options.stateDir, options.night);
      if (!queue) {
        throw new Error("no queue for night " + options.night);
      }

      const endsAt = nightEndsAt(queue.startedAt, options.nightHours);
      const ids = queue.items.map((item) => item.id);

      const run: ItemsRun = {
        ...night,
        queue,
        ids,
        endsAt,
        itemsRun: 0,
        untouchedLogged: false,
        reportedTo: undefined,
      };

      await runItemsEpoch(run);

      const counts = nightCounts(options.stateDir, ids);
      options.log.append({
        role: "supervisor",
        type: "night.end",
        text: "night " + options.night + " ends: " + countsText(counts),
      });

      return {
        status: "finished",
        resumed,
        tookOver,
        counts,
        reportedTo: run.reportedTo,
      };
    } finally {
      journal.close();
    }
  } finally {
    options.log.stop();
    releaseLock(options.stateDir);
  }
}
