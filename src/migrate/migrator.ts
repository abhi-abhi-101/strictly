import path from "node:path";
import type { Ledger } from "../ledger/ledger.js";
import type { WorkItem } from "../types.js";
import { runTirion, type TirionTurn } from "./tirion.js";
import { writeNightSettings, denyEditsFor, trackedFiles } from "./night-settings.js";
import { resetWorktree, stageAndWriteTree, changedPaths } from "../git/worktree.js";
import { parseFinalText, type TurnSummary } from "../plan/repair.js";

export type MigratorContext = {
  ledger: Pick<Ledger, "addSession">;
  stateDir: string;
  settingsBase: string;
  authFrom: string;
  model: string;
  timeoutSec: number;
  command?: string;
  commandArgs?: readonly string[];
  graceSec?: number;
  log?: (event: string, data: Record<string, string | number | boolean>) => void;
  now?: () => Date;
};

export type FixTurnInput = {
  item: WorkItem;
  worktree: string;
  baseSha: string;
  round: number;
  brief: string;
  maxRequests: number;
  resumeSessionId?: string;
};

export type FixTurnResult = {
  turn: TirionTurn;
  tree: string;
  changed: string[];
  summary: TurnSummary;
};

export function allowedEdits(item: WorkItem): string[] {
  if (item.job === "ratchet") {
    return [item.path, "strict-files.json"];
  }
  return [item.path];
}

export function itemFileName(id: string): string {
  return id.replace(/[^A-Za-z0-9._-]/g, "_");
}

export async function fixTurn(ctx: MigratorContext, input: FixTurnInput): Promise<FixTurnResult> {
  const now = ctx.now ?? (() => new Date());
  if (input.round === 0) {
    await resetWorktree(input.worktree, input.baseSha);
  }

  const allow = allowedEdits(input.item);
  const tracked = await trackedFiles(input.worktree);
  const deny = denyEditsFor(tracked, allow);
  const settingsPath = writeNightSettings({
    stateDir: ctx.stateDir,
    itemId: input.item.id,
    basePath: ctx.settingsBase,
    authFrom: ctx.authFrom,
    allowEdits: allow,
    denyEdits: deny,
  });

  const startedAt = now().toISOString();
  const resultFile = path.join(ctx.stateDir, "tirion", itemFileName(input.item.id) + "-r" + input.round + ".json");

  ctx.log?.("tirion-start", {
    item: input.item.id,
    round: input.round,
    model: ctx.model,
    maxRequests: input.maxRequests,
  });

  const turn = await runTirion({
    worktree: input.worktree,
    brief: input.brief,
    model: ctx.model,
    maxRequests: input.maxRequests,
    timeoutSec: ctx.timeoutSec,
    settingsPath,
    resultFile,
    resumeSessionId: input.resumeSessionId,
    command: ctx.command,
    commandArgs: ctx.commandArgs,
    graceSec: ctx.graceSec,
    onSessionId: (id) =>
      ctx.log?.("tirion-session", {
        item: input.item.id,
        round: input.round,
        sessionId: id,
      }),
  });

  const tree = await stageAndWriteTree(input.worktree);
  const changed = await changedPaths(input.worktree, input.baseSha, tree);

  const endedAt = now().toISOString();
  ctx.ledger.addSession({
    item: input.item.id,
    round: input.round,
    sessionId: turn.sessionId ?? "unknown",
    startedAt,
    endedAt,
    exitCode: turn.exitCode,
    treeHash: tree,
    requests: turn.requests,
  });

  ctx.log?.("tirion-end", {
    item: input.item.id,
    round: input.round,
    kind: turn.kind,
    requests: turn.requests,
    denials: turn.denials,
    changed: changed.length,
  });

  return {
    turn,
    tree,
    changed,
    summary: parseFinalText(turn.finalText),
  };
}
