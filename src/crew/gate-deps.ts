import { decide as askKernel, openPromotionLedger } from "../gate/promotion.js";
import { promote as carryOut } from "../gate/promote.js";
import { openOrUpdatePr } from "../gate/pull-request.js";
import { waitForChecks, sonarGate } from "../gate/checks.js";
import { treeOf } from "../git/worktree.js";
import type { GitHubClient } from "../github/client.js";
import type { SonarClient } from "../sonar/client.js";
import type { Ledger } from "../ledger/ledger.js";
import type { GateStepDeps } from "./gate-step.js";
import type { PromoteStepDeps } from "./promote-step.js";

export type GateSetup = {
  github: Pick<
    GitHubClient,
    | "findPrByHead"
    | "createPr"
    | "updateIssue"
    | "addLabels"
    | "listCheckRuns"
    | "getPr"
    | "mergePr"
    | "upsertComment"
    | "findOrCreateIssue"
  >;
  sonar:
    | {
        client: Pick<SonarClient, "projectStatus" | "searchIssues">;
        projectKey: string;
      }
    | undefined;
  ledger: Pick<
    Ledger,
    "beginEffect" | "completeEffect" | "setItemStatus" | "listItems"
  >;
  promotions: ReturnType<typeof openPromotionLedger>;
  night: string;
  remote: string;
  baseBranch: string;
  author: { name: string; email: string };
  commitDate: string;
  repoDir: string;
  itemWt: string;
  tsconfig: string;
  requiredChecks: readonly string[];
  proofCheck: string;
  gateTimeoutMs: number;
  pollMs: number;
  maxRepairRounds: number;
  maxMerges: number;
  log: (event: string, data: Record<string, string | number | boolean>) => void;
  sleep?: (ms: number) => Promise<void>;
};

export function mergedTonight(
  ledger: Pick<Ledger, "listItems">,
  night: string
): number {
  return ledger.listItems(night).filter((item) => item.status === "merged").length;
}

export function gateDeps(
  setup: GateSetup,
  repair: GateStepDeps["repair"],
  position?: { index: number; total: number }
): GateStepDeps {
  const sonar = setup.sonar;
  const prContext = {
    ledger: setup.ledger,
    github: setup.github,
    night: setup.night,
    remote: setup.remote,
    baseBranch: setup.baseBranch,
    author: setup.author,
    commitDate: setup.commitDate,
    log: setup.log,
  };

  return {
    openPr: (input) => openOrUpdatePr(prContext, { ...input, worktree: setup.itemWt }),
    waitChecks: (headSha) =>
      waitForChecks(setup.github, headSha, setup.requiredChecks, {
        timeoutMs: setup.gateTimeoutMs,
        pollMs: setup.pollMs,
        sleep: setup.sleep,
      }),
    sonarGate: sonar === undefined ? undefined : (prNumber) => sonarGate(sonar.client, sonar.projectKey, prNumber),
    repair,
    maxRepairRounds: setup.maxRepairRounds,
    position,
    tsconfig: setup.tsconfig,
  };
}

export function promoteDeps(setup: GateSetup): PromoteStepDeps {
  const promoteContext = {
    ledger: setup.ledger,
    github: setup.github,
    night: setup.night,
    log: setup.log,
  };

  return {
    decide: (itemId, headSha, locks) =>
      askKernel(itemId, headSha, locks, setup.promotions),
    headTree: (headSha) => treeOf(setup.repoDir, headSha),
    mergesSoFar: () => mergedTonight(setup.ledger, setup.night),
    maxMerges: setup.maxMerges,
    proofCheck: setup.proofCheck,
    promote: (input) => carryOut(promoteContext, input),
  };
}
