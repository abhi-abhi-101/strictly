import type { TsModule } from "../prove/load-ts.js";
import type { FullProof } from "../prove/prover.js";
import { git, resetWorktree, changedPaths } from "../git/worktree.js";
import { prove } from "../prove/prover.js";
import { viewOf } from "../migrate/fix-loop.js";
import { factsOf } from "../gate/evidence-card.js";
import { surveyStrictErrors } from "../survey/strict-errors.js";
import { surveyShortcuts } from "../survey/shortcuts.js";
import type { WorkItem, StrictFlag } from "../types.js";
import type { SurveyDeps } from "./item-steps.js";
import type { ProveStepDeps } from "./prove-step.js";

export type Target = {
  ts: TsModule;
  baseWt: string;
  itemWt: string;
  tsconfig: string;
  flags: StrictFlag[];
  maxPlainCasts: number;
};

export async function putTree(
  wt: string,
  baseSha: string,
  tree: string
): Promise<string[]> {
  await resetWorktree(wt, baseSha);
  await git(wt, ["read-tree", "-u", "--reset", tree]);
  return changedPaths(wt, baseSha, tree);
}

export function fullProof(
  target: Target,
  item: WorkItem,
  changed: string[]
): FullProof {
  const proof = prove(
    target.ts,
    item,
    target.baseWt,
    target.itemWt,
    changed,
    {
      tsconfig: target.tsconfig,
      flags: target.flags,
      maxPlainCastsForTierA: target.maxPlainCasts,
    }
  );
  if (proof.kind !== "full") {
    throw new Error("expected a full proof for " + item.id);
  }
  return proof;
}

export async function freshItem(
  target: Target,
  item: WorkItem,
  now: number
): Promise<WorkItem | undefined> {
  if (item.job === "ratchet" && item.flag) {
    const found = surveyStrictErrors(target.ts, target.baseWt, target.tsconfig, [
      item.flag,
    ])[0]?.files[item.path];
    if (!found || found.count === 0) {
      return undefined;
    }
    return { ...item, strictErrors: found.codes, diagnostics: found.messages };
  }
  if (item.job === "shortcut") {
    const found = (
      await surveyShortcuts(target.ts, target.baseWt, [item.path], now)
    )[0];
    if (!found || found.shortcuts.length === 0) {
      return undefined;
    }
    return {
      ...item,
      shortcuts: found.shortcuts.map((s) => ({
        kind: s.kind,
        line: s.line,
        ageDays: s.ageDays,
      })),
    };
  }
  return item;
}

export function surveyDeps(
  target: Target,
  fetchBase: () => Promise<string>,
  now: () => number
): SurveyDeps {
  return {
    baseSha: async () => {
      const sha = await fetchBase();
      await resetWorktree(target.baseWt, sha);
      return sha;
    },
    surveyItem: async (item: WorkItem, baseSha: string) => {
      await resetWorktree(target.baseWt, baseSha);
      return freshItem(target, item, now());
    },
  };
}

export function proveDeps(target: Target): ProveStepDeps {
  return {
    prove: async ({ item, baseSha, tree }) => {
      await resetWorktree(target.baseWt, baseSha);
      const changed = await putTree(target.itemWt, baseSha, tree);
      const proof = fullProof(target, item, changed);
      return { view: viewOf(proof), facts: factsOf(proof, item.path) };
    },
  };
}
