import type { Ledger } from "../ledger/ledger.js";
import { git, resetWorktree } from "../git/worktree.js";
import { fixTurn, type MigratorContext } from "../migrate/migrator.js";
import { runFixLoop, viewOf, type FixLoopResult } from "../migrate/fix-loop.js";
import { factsOf } from "../gate/evidence-card.js";
import { fullProof, putTree, type Target } from "./target.js";
import type { FixStepDeps } from "./item-steps.js";
import type { GateStepDeps } from "./gate-step.js";

export const BUSY_REST_MS = 20 * 60 * 1000;
export const MINUTE_LIMIT_WAIT_MS = 65 * 1000;

export type ModelPool = {
  order: readonly string[];
  out: Set<string>;
  restUntil: Map<string, number>;
};

export function modelPool(order: readonly string[]): ModelPool {
  return { order, out: new Set(), restUntil: new Map() };
}

export function currentModel(pool: ModelPool, now: number = Date.now()): string | undefined {
  const open = pool.order.filter((model) => !pool.out.has(model));
  const awake = open.find((model) => {
    const until = pool.restUntil.get(model);
    return until === undefined || until <= now;
  });
  if (awake !== undefined) {
    return awake;
  }
  let first: string | undefined;
  let firstWake = Infinity;
  for (const model of open) {
    const until = pool.restUntil.get(model) ?? 0;
    if (until < firstWake) {
      first = model;
      firstWake = until;
    }
  }
  return first;
}

export type TirionSetup = {
  ledger: Pick<Ledger, "addSession">;
  stateDir: string;
  settingsBase: string;
  authFrom: string;
  timeoutSec: number;
  firstTurnRequests: number;
  repairTurnRequests: number;
  maxRepairRounds: number;
  command?: string;
  commandArgs?: readonly string[];
  graceSec?: number;
  log: (event: string, data: Record<string, string | number | boolean>) => void;
  now: () => Date;
  sleep?: (ms: number) => Promise<void>;
};

export const REPAIR_ROUND_BASE = 10;

function migratorContext(setup: TirionSetup, model: string): MigratorContext {
  return {
    ledger: setup.ledger,
    stateDir: setup.stateDir,
    settingsBase: setup.settingsBase,
    authFrom: setup.authFrom,
    model,
    timeoutSec: setup.timeoutSec,
    command: setup.command,
    commandArgs: setup.commandArgs,
    graceSec: setup.graceSec,
    log: setup.log,
    now: setup.now,
  };
}

export function outOfModels(requests: number): FixLoopResult {
  return {
    status: "tirion-failed",
    view: undefined,
    rounds: [],
    sessionId: undefined,
    tree: undefined,
    requests,
    summary: undefined,
    stopKind: "rate_limited",
    daily: true,
  };
}

export function fixDeps(target: Target, setup: TirionSetup, pool: ModelPool): FixStepDeps {
  const sleep = setup.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  return {
    fix: async (input) => {
      let spent = 0;
      const tried = new Set<string>();
      let waits = 0;
      let model = currentModel(pool, setup.now().getTime());
      while (model !== undefined) {
        const ctx = migratorContext(setup, model);
        await resetWorktree(target.baseWt, input.baseSha);
        const result = await runFixLoop(
          {
            turn: (t) =>
              fixTurn(ctx, {
                item: input.item,
                worktree: target.itemWt,
                baseSha: input.baseSha,
                ...t,
              }),
            prove: async (changed) => viewOf(fullProof(target, input.item, changed)),
            diff: () => git(target.itemWt, ["diff", "-U0", input.baseSha, "--", input.item.path]),
          },
          {
            item: input.item,
            maxRepairRounds: setup.maxRepairRounds,
            firstTurnRequests: setup.firstTurnRequests,
            repairTurnRequests: setup.repairTurnRequests,
            maxPlainCasts: target.maxPlainCasts,
            brief: input.brief,
          }
        );
        if (result.status !== "tirion-failed") {
          return { ...result, requests: result.requests + spent };
        }
        spent += result.requests;
        tried.add(model);
        if (result.daily) {
          pool.out.add(model);
          setup.log("model-out", { item: input.item.id, model });
          model = currentModel(pool, setup.now().getTime());
          waits = 0;
          continue;
        }
        if (result.stopKind === "rate_limited" && waits < 2) {
          waits++;
          setup.log("model-wait", { item: input.item.id, model, seconds: MINUTE_LIMIT_WAIT_MS / 1000 });
          await sleep(MINUTE_LIMIT_WAIT_MS);
          continue;
        }
        if (result.stopKind === "provider_busy" || result.stopKind === "provider_error") {
          pool.restUntil.set(model, setup.now().getTime() + BUSY_REST_MS);
          setup.log("model-resting", { item: input.item.id, model, minutes: BUSY_REST_MS / 60000 });
          const next = currentModel(pool, setup.now().getTime());
          if (next !== undefined && !tried.has(next)) {
            model = next;
            waits = 0;
            continue;
          }
        }
        return { ...result, requests: spent };
      }
      return outOfModels(spent);
    },
  };
}

export function repairDep(target: Target, setup: TirionSetup, pool: ModelPool): GateStepDeps["repair"] {
  return async (input) => {
    const model = currentModel(pool, setup.now().getTime());
    if (model === undefined) {
      return { tree: undefined, sessionId: input.sessionId, requests: 0, proof: undefined };
    }
    await putTree(target.itemWt, input.baseSha, input.tree);
    const result = await fixTurn(migratorContext(setup, model), {
      item: input.item,
      worktree: target.itemWt,
      baseSha: input.baseSha,
      round: REPAIR_ROUND_BASE + input.round,
      brief: input.brief,
      maxRequests: setup.repairTurnRequests,
      resumeSessionId: input.sessionId,
    });
    if (result.turn.daily) {
      pool.out.add(model);
      setup.log("model-out", { item: input.item.id, model });
    } else if (result.turn.kind === "provider_busy" || result.turn.kind === "provider_error") {
      pool.restUntil.set(model, setup.now().getTime() + BUSY_REST_MS);
      setup.log("model-resting", { item: input.item.id, model, minutes: BUSY_REST_MS / 60000 });
    }
    const sessionId = result.turn.sessionId ?? input.sessionId;
    if (result.tree === input.tree) {
      return { tree: undefined, sessionId, requests: result.turn.requests, proof: undefined };
    }
    await resetWorktree(target.baseWt, input.baseSha);
    const proof = fullProof(target, input.item, result.changed);
    return {
      tree: result.tree,
      sessionId,
      requests: result.turn.requests,
      proof: { view: viewOf(proof), facts: factsOf(proof, input.item.path) },
    };
  };
}
