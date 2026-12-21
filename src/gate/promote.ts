import { z } from "zod";
import type { Ledger } from "../ledger/ledger.js";
import type { GitHubClient } from "../github/client.js";
import type { Tier, WorkItem } from "../types.js";
import { prTitle, GATE_MARKER, gateComment, type GateCommentInput } from "./evidence-card.js";
import { effectKey } from "./pull-request.js";
import type { Action } from "./promotion.js";

export const NEEDS_HUMAN_LABEL = "needs-human";

export type PromoteContext = {
  ledger: Pick<Ledger, "beginEffect" | "completeEffect" | "setItemStatus">;
  github: Pick<GitHubClient, "getPr" | "mergePr" | "addLabels" | "upsertComment" | "findOrCreateIssue">;
  night: string;
  log?: (event: string, data: Record<string, string | number | boolean>) => void;
};

export type GateFacts = Omit<GateCommentInput, "decision" | "reasons">;

export type PromoteInput = {
  item: WorkItem;
  tier: Tier;
  action: Action;
  round: number;
  pr?: { number: number; headSha: string };
  gate?: GateFacts;
  findings?: string[];
  sessions?: string[];
};

export type PromoteResult =
  | { status: "merged"; prNumber: number; mergeSha: string | undefined }
  | { status: "needs_human"; prNumber: number | undefined; reasons: string[] }
  | { status: "issue"; issueNumber: number; created: boolean };

export function issueTitle(item: WorkItem): string {
  return "strictly(" + item.job + (item.flag !== undefined ? ", " + item.flag : "") + "): " + item.path + " needs a person";
}

export function issueBody(night: string, item: WorkItem, tier: Tier, reasons: string[], findings: string[], sessions: string[]): string {
  const lines = [
    "The crew tried to fix " + item.path + " on the night " + night + " and did not open a pull request.",
    "",
    "Item: " + item.id,
    "Tier: " + tier,
    "Why it stopped:",
  ];

  if (reasons.length === 0) {
    lines.push("- no reason recorded");
  } else {
    for (const reason of reasons) {
      lines.push("- " + reason);
    }
  }

  if (findings.length > 0) {
    lines.push("", "What the proof found:");
    const toShow = findings.slice(0, 20);
    for (const finding of toShow) {
      lines.push("- " + finding);
    }
    if (findings.length > 20) {
      lines.push("- (" + (findings.length - 20) + " more)");
    }
  }

  lines.push("", "Tirion sessions: " + (sessions.length > 0 ? sessions.join(", ") : "none"), "");
  lines.push("Strictly opens a pull request for this file only after a fix passes the proof.");

  return lines.join("\n") + "\n";
}

const MergeRecord = z.object({ merged: z.boolean(), sha: z.string().optional(), reason: z.string().optional() });
const IssueRecord = z.object({ number: z.number(), created: z.boolean() });

async function openIssue(ctx: PromoteContext, input: PromoteInput): Promise<PromoteResult> {
  const { item, tier, action, round } = input;
  const key = effectKey(ctx.night, item.id, "issue", round);
  const begin = ctx.ledger.beginEffect(key, "issue");
  if (begin.state === "done") {
    const parsed = IssueRecord.safeParse(begin.result);
    if (!parsed.success) {
      throw new Error("bad effect record for " + key);
    }
    ctx.ledger.setItemStatus(ctx.night, item.id, "issue", { tier });
    return { status: "issue", issueNumber: parsed.data.number, created: parsed.data.created };
  }
  const body = issueBody(ctx.night, item, tier, action.reasons, input.findings ?? [], input.sessions ?? []);
  const title = issueTitle(item);
  const { issue, created } = await ctx.github.findOrCreateIssue(title, title, body);
  if (!created) {
    await ctx.github.upsertComment(issue.number, "<!-- strictly:night " + ctx.night + " -->", body);
  }
  ctx.ledger.completeEffect(key, { number: issue.number, created });
  ctx.ledger.setItemStatus(ctx.night, item.id, "issue", { tier });
  ctx.log?.("issue", { item: item.id, issue: issue.number, created });
  return { status: "issue", issueNumber: issue.number, created };
}

async function handToPerson(ctx: PromoteContext, input: PromoteInput, reasons: string[]): Promise<PromoteResult> {
  if (input.pr !== undefined) {
    await ctx.github.addLabels(input.pr.number, [NEEDS_HUMAN_LABEL]);
    if (input.gate !== undefined) {
      await ctx.github.upsertComment(input.pr.number, GATE_MARKER, gateComment({ ...input.gate, decision: "needs a person", reasons }));
    }
  }
  ctx.ledger.setItemStatus(ctx.night, input.item.id, "needs_human", { tier: input.tier, prNumber: input.pr?.number });
  ctx.log?.("needs_human", { item: input.item.id, reasons: reasons.join("; ") });
  return { status: "needs_human", prNumber: input.pr?.number, reasons };
}

type MergeAttempt = { merged: true; sha: string | undefined } | { merged: false; reason: string };

async function tryMerge(ctx: PromoteContext, input: PromoteInput, pr: { number: number; headSha: string }): Promise<MergeAttempt> {
  const key = effectKey(ctx.night, input.item.id, "merge", input.round);
  const begin = ctx.ledger.beginEffect(key, "merge");
  if (begin.state === "done") {
    const parsed = MergeRecord.safeParse(begin.result);
    if (!parsed.success) {
      throw new Error("bad effect record for " + key);
    }
    return parsed.data.merged ? { merged: true, sha: parsed.data.sha } : { merged: false, reason: parsed.data.reason ?? "the merge was refused" };
  }
  if (begin.state === "intent") {
    const current = await ctx.github.getPr(pr.number);
    if (current.merged === true || typeof current.merged_at === "string") {
      ctx.ledger.completeEffect(key, { merged: true });
      return { merged: true, sha: undefined };
    }
  }
  const outcome = await ctx.github.mergePr(pr.number, {
    sha: pr.headSha,
    method: "squash",
    title: prTitle(input.item) + " (#" + pr.number + ")",
  });
  if (outcome.ok) {
    ctx.ledger.completeEffect(key, { merged: true, sha: outcome.sha });
    return { merged: true, sha: outcome.sha };
  }
  const reason = "the merge was refused: " + outcome.reason + " (" + outcome.message + ")";
  ctx.ledger.completeEffect(key, { merged: false, reason });
  return { merged: false, reason };
}

export async function promote(ctx: PromoteContext, input: PromoteInput): Promise<PromoteResult> {
  if (input.action.action === "issue") {
    return openIssue(ctx, input);
  }
  if (input.action.action === "needs-human") {
    return handToPerson(ctx, input, input.action.reasons);
  }
  const pr = input.pr;
  if (pr === undefined) {
    throw new Error("merge needs a pull request for " + input.item.id);
  }
  const attempt = await tryMerge(ctx, input, pr);
  if (!attempt.merged) {
    return handToPerson(ctx, input, [attempt.reason]);
  }
  ctx.ledger.setItemStatus(ctx.night, input.item.id, "merged", { tier: input.tier, prNumber: pr.number });
  if (input.gate !== undefined) {
    await ctx.github.upsertComment(pr.number, GATE_MARKER, gateComment({ ...input.gate, decision: "merged", reasons: input.action.reasons }));
  }
  ctx.log?.("merged", { item: input.item.id, pr: pr.number });
  return { status: "merged", prNumber: pr.number, mergeSha: attempt.sha };
}
