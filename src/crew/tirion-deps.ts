import type { Ledger } from "../ledger/ledger.js";
import { git, resetWorktree } from "../git/worktree.js";
import { fixTurn, type MigratorContext } from "../migrate/migrator.js";
import { runFixLoop, viewOf, type FixLoopResult } from "../migrate/fix-loop.js";
import { factsOf } from "../gate/evidence-card.js";
import { fullProof, putTree, type Target } from "./target.js";
import type { FixStepDeps } from "./item-steps.js";
import type { GateStepDeps } from "./gate-step.js";

export type ModelPool = { order: readonly string[]; out: Set<string> };

export function modelPool(order: readonly string[]): ModelPool {
  return { order, out: new Set() };
}

export function currentModel(pool: ModelPool): string | undefined {
  return pool.order.find((model) => !pool.out.has(model));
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
  return {
    fix: async (input) => {
      let spent = 0;
      let model = currentModel(pool);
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
        if (result.status !== "tirion-failed" || !result.daily) {
          return { ...result, requests: result.requests + spent };
        }
        pool.out.add(model);
        spent += result.requests;
        setup.log("model-out", { item: input.item.id, model });
        model = currentModel(pool);
      }
      return outOfModels(spent);
    },
  };
}

export function repairDep(target: Target, setup: TirionSetup, pool: ModelPool): GateStepDeps["repair"] {
  return async (input) => {
    const model = currentModel(pool);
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
