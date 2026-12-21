import { z } from "zod";
import type { Ledger } from "../ledger/ledger.js";
import type { GitHubClient } from "../github/client.js";
import type { WorkItem } from "../types.js";
import { branchName, commitTree, pushBranch } from "../git/worktree.js";
import { prTitle } from "./evidence-card.js";

export type PrContext = {
  ledger: Pick<Ledger, "beginEffect" | "completeEffect">;
  github: Pick<GitHubClient, "findPrByHead" | "createPr" | "updateIssue" | "addLabels">;
  night: string;
  remote: string;
  baseBranch: string;
  author: { name: string; email: string };
  commitDate: string;
  log?: (event: string, data: Record<string, string | number | boolean>) => void;
};

export type OpenPrInput = {
  item: WorkItem;
  worktree: string;
  tree: string;
  parentSha: string;
  round: number;
  tier: "A" | "B";
  sessionIds: string[];
  summary: string;
  card: string;
};

export type OpenPrResult = {
  prNumber: number;
  url: string;
  headSha: string;
  branch: string;
  created: boolean;
};

export function commitMessage(night: string, item: WorkItem, summary: string, sessionIds: string[]): string {
  const body = summary || "Fix proved by the crew.";
  return `${prTitle(item)}\n\n${body}\n\nTirion-Session: ${sessionIds.join(", ")}\nStrictly-Item: ${item.id}\nStrictly-Night: ${night}\n`;
}

export function effectKey(night: string, itemId: string, effect: string, round: number): string {
  return `${night}:${itemId}:${effect}:${round}`;
}

const PrDoneSchema = z.object({ prNumber: z.number(), url: z.string(), created: z.boolean() });

export async function openOrUpdatePr(ctx: PrContext, input: OpenPrInput): Promise<OpenPrResult> {
  const branch = branchName(ctx.night, input.item);
  const message = commitMessage(ctx.night, input.item, input.summary, input.sessionIds);
  const headSha = await commitTree(input.worktree, input.tree, input.parentSha, message, ctx.author, ctx.commitDate);

  const pushKey = effectKey(ctx.night, input.item.id, "push", input.round);
  ctx.ledger.beginEffect(pushKey, "push");
  const result = await pushBranch(input.worktree, ctx.remote, branch, headSha);
  if (!result.ok) {
    throw new Error(`push of ${branch} failed: ${result.reason}: ${result.detail}`);
  }
  ctx.ledger.completeEffect(pushKey, { branch, headSha });
  ctx.log?.("pushed", { item: input.item.id, branch, headSha });

  const prKey = effectKey(ctx.night, input.item.id, "pr", input.round);
  const begin = ctx.ledger.beginEffect(prKey, "pr");

  let prNumber: number;
  let url: string;
  let created: boolean;

  if (begin.state === "done" && PrDoneSchema.safeParse(begin.result).success) {
    const data = PrDoneSchema.parse(begin.result);
    prNumber = data.prNumber;
    url = data.url;
    created = false;
  } else {
    const existing = await ctx.github.findPrByHead(branch);
    if (existing) {
      prNumber = existing.number;
      url = existing.html_url;
      created = false;
    } else {
      const pr = await ctx.github.createPr({
        title: prTitle(input.item),
        head: branch,
        base: ctx.baseBranch,
        body: input.card,
      });
      prNumber = pr.number;
      url = pr.html_url;
      created = true;
    }
  }

  if (!created) {
    await ctx.github.updateIssue(prNumber, { body: input.card });
  }

  if (begin.state !== "done") {
    ctx.ledger.completeEffect(prKey, { prNumber, url, created });
  }

  ctx.log?.(created ? "pr-opened" : "pr-updated", { item: input.item.id, prNumber });

  await ctx.github.addLabels(prNumber, ["strictly", input.tier === "A" ? "tier-a" : "tier-b"]);

  return { prNumber, url, headSha, branch, created };
}
