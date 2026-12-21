import type { Tier, WorkItem } from "../types.js";
import type { FullProof } from "../prove/prover.js";
import { initialBrief } from "../plan/brief.js";
import { addedLines, repairBrief, noChangeBrief, type TurnSummary } from "../plan/repair.js";
import type { TirionKind } from "./tirion-result.js";
import type { FixTurnResult } from "./migrator.js";

export type ProofView = {
  tier: Tier;
  reasons: string[];
  findings: string[];
  guardReasons: string[];
  jsChanged: boolean;
  jsDiff: string;
  diagnostics: string[];
};

export function viewOf(proof: FullProof): ProofView {
  return {
    tier: proof.result.tier,
    reasons: [...proof.reasons],
    findings: [...proof.result.findings],
    guardReasons: [...proof.guard.reasons],
    jsChanged: proof.emit.js.result === "CHANGED",
    jsDiff: proof.emit.js.diff,
    diagnostics: [...proof.strict.diagnostics],
  };
}

export function typesOnly(item: WorkItem): boolean {
  return item.job === "shortcut" || (item.job === "ratchet" && item.flag === "noImplicitAny");
}

const REPAIR_GUARD_TERMS = ["non-null", "double cast", "definite assignment"] as const;

export function needsRepair(item: WorkItem, view: ProofView): boolean {
  if (view.tier === "BLOCKED") {
    return true;
  }
  if (view.tier !== "B") {
    return false;
  }
  if (view.guardReasons.some((r) => r.includes("plain casts"))) {
    return true;
  }
  if (!typesOnly(item)) {
    return false;
  }
  return (
    view.jsChanged ||
    view.guardReasons.some((r) => REPAIR_GUARD_TERMS.some((term) => r.includes(term)))
  );
}

export const PROVIDER_TROUBLE: readonly TirionKind[] = [
  "rate_limited",
  "config_error",
  "provider_busy",
  "provider_error",
];

export type FixLoopDeps = {
  turn: (input: {
    round: number;
    brief: string;
    maxRequests: number;
    resumeSessionId?: string;
  }) => Promise<FixTurnResult>;
  prove: (changed: string[]) => Promise<ProofView>;
  diff: () => Promise<string>;
};

export type FixLoopOptions = {
  item: WorkItem;
  maxRepairRounds: number;
  firstTurnRequests: number;
  repairTurnRequests: number;
  maxPlainCasts: number;
  rules?: Readonly<Record<string, { name: string; summary: string }>>;
  brief?: string;
};

export type RoundRecord = {
  round: number;
  purpose: "first" | "repair" | "no-change";
  turnKind: TirionKind;
  requests: number;
  changed: number;
  tier: Tier | "NOCHANGE";
  reasons: string[];
};

export type FixLoopResult = {
  status: "proved" | "no-change" | "tirion-failed";
  view: ProofView | undefined;
  rounds: RoundRecord[];
  sessionId: string | undefined;
  tree: string | undefined;
  requests: number;
  summary: TurnSummary | undefined;
  stopKind: TirionKind | undefined;
  daily: boolean;
};

export async function runFixLoop(
  deps: FixLoopDeps,
  options: FixLoopOptions
): Promise<FixLoopResult> {
  const {
    item,
    maxRepairRounds,
    firstTurnRequests,
    repairTurnRequests,
    maxPlainCasts,
    rules,
  } = options;

  let round = 0;
  let brief = options.brief ?? initialBrief(item, { maxPlainCasts, rules });
  let maxRequests = firstTurnRequests;
  let purpose: "first" | "repair" | "no-change" = "first";
  let resume: string | undefined;
  let repairs = 0;
  let noChangeRetried = false;
  const rounds: RoundRecord[] = [];
  let requests = 0;
  let view: ProofView | undefined;
  let sessionId: string | undefined;
  let tree: string | undefined;
  let summary: TurnSummary | undefined;
  let stopKind: TirionKind | undefined;
  let daily = false;

  const finish = (status: FixLoopResult["status"]): FixLoopResult => ({
    status,
    view,
    rounds,
    sessionId,
    tree,
    requests,
    summary,
    stopKind,
    daily,
  });

  while (true) {
    const r = await deps.turn({
      round,
      brief,
      maxRequests,
      resumeSessionId: resume,
    });
    requests += r.turn.requests;
    sessionId = r.turn.sessionId ?? sessionId;
    tree = r.tree;
    summary = r.summary;

    const trouble =
      PROVIDER_TROUBLE.includes(r.turn.kind) ||
      r.turn.kind === "asked_permission" ||
      r.turn.kind === "timed_out" ||
      r.turn.kind === "refused" ||
      r.turn.kind === "failed";

    if (r.changed.length === 0) {
      rounds.push({
        round,
        purpose,
        turnKind: r.turn.kind,
        requests: r.turn.requests,
        changed: 0,
        tier: "NOCHANGE",
        reasons: [],
      });
      if (trouble) {
        stopKind = r.turn.kind;
        daily = r.turn.daily;
        return finish("tirion-failed");
      }
      if (!noChangeRetried && sessionId !== undefined) {
        noChangeRetried = true;
        brief = noChangeBrief(view?.diagnostics ?? item.diagnostics ?? []);
        purpose = "no-change";
        maxRequests = repairTurnRequests;
        resume = sessionId;
        round += 1;
        continue;
      }
      return finish(view !== undefined ? "proved" : "no-change");
    }

    view = await deps.prove(r.changed);
    rounds.push({
      round,
      purpose,
      turnKind: r.turn.kind,
      requests: r.turn.requests,
      changed: r.changed.length,
      tier: view.tier,
      reasons: view.reasons,
    });

    if (trouble) {
      stopKind = r.turn.kind;
      daily = r.turn.daily;
      return finish("proved");
    }

    if (
      needsRepair(item, view) &&
      repairs < maxRepairRounds &&
      sessionId !== undefined
    ) {
      repairs += 1;
      const diffText = await deps.diff();
      brief = repairBrief({
        result: view.tier === "BLOCKED" ? "blocked" : "tier " + view.tier,
        findings: view.findings,
        added: addedLines(diffText),
        jsDiff: typesOnly(item) && view.jsChanged ? view.jsDiff : undefined,
        diagnostics: view.diagnostics,
        maxPlainCasts,
      });
      purpose = "repair";
      maxRequests = repairTurnRequests;
      resume = sessionId;
      round += 1;
      continue;
    }
    return finish("proved");
  }
}
