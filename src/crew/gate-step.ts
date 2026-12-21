import { z } from "zod";
import type { WorkItem } from "../types.js";
import { renderCard, type CardFacts } from "../gate/evidence-card.js";
import type { OpenPrResult } from "../gate/pull-request.js";
import { gateLine, type ChecksOutcome, type SonarOutcome } from "../gate/checks.js";
import { fixableIssues, sonarRepairBrief } from "../gate/sonar-repair.js";
import { FixOutputSchema, SurveyOutputSchema, runStep, savedOutput, type FixOutput, type StepContext, type StepResult, type SurveyOutput } from "./item-steps.js";
import { ProveOutputSchema, type ProofFacts } from "./prove-step.js";

export const GateOutputSchema = z.object({
  tier: z.enum(["A", "B", "C", "BLOCKED"]),
  pr: z.object({
    number: z.number(),
    url: z.string(),
    headSha: z.string(),
    branch: z.string(),
  }).optional(),
  tree: z.string().optional(),
  checks: z.array(z.object({ name: z.string(), conclusion: z.string() })),
  checksStatus: z.enum(["passed", "failed", "timed_out", "none"]),
  sonar: z.object({ status: z.string(), failed: z.array(z.string()) }).optional(),
  repairRounds: z.number().int().nonnegative(),
  sessions: z.array(z.string()),
  findings: z.array(z.string()),
  reasons: z.array(z.string()),
});

export type GateOutput = z.infer<typeof GateOutputSchema>;

export type RepairOutcome = {
  tree: string | undefined;
  sessionId: string | undefined;
  requests: number;
  proof: ProofFacts | undefined;
};

export type OpenPrRequest = {
  item: WorkItem;
  tree: string;
  parentSha: string;
  round: number;
  tier: "A" | "B";
  sessionIds: string[];
  summary: string;
  card: string;
};

export type RepairRequest = {
  item: WorkItem;
  baseSha: string;
  tree: string;
  sessionId: string | undefined;
  brief: string;
  round: number;
};

export type GateStepDeps = {
  openPr: (input: OpenPrRequest) => Promise<OpenPrResult>;
  waitChecks: (headSha: string) => Promise<ChecksOutcome>;
  sonarGate?: (prNumber: number) => Promise<SonarOutcome>;
  repair: (input: RepairRequest) => Promise<RepairOutcome>;
  maxRepairRounds: number;
  position?: { index: number; total: number };
  tsconfig?: string;
};

export function gateSummary(output: GateOutput): string {
  if (output.pr === undefined) {
    return "no pull request for tier " + output.tier;
  }
  let s = "pull request #" + output.pr.number + ", checks " + output.checksStatus;
  if (output.sonar !== undefined) {
    s += ", quality gate " + output.sonar.status;
  }
  if (output.repairRounds > 0) {
    s += ", after " + output.repairRounds + " SonarQube repair round" + (output.repairRounds === 1 ? "" : "s");
  }
  return s;
}

type GateLoopState = {
  tier: "A" | "B";
  facts: CardFacts;
  tree: string;
  parentSha: string;
  rounds: { purpose: string; tier: string }[];
  sessionId: string | undefined;
  findings: string[];
  reasons: string[];
  sessions: string[];
};

async function gateRounds(
  ctx: StepContext,
  deps: GateStepDeps,
  id: string,
  survey: SurveyOutput,
  fix: FixOutput,
  state: GateLoopState
): Promise<GateOutput> {
  for (let round = 0; ; round++) {
    const card = renderCard({
      item: survey.item,
      tier: state.tier,
      baseSha: survey.baseSha,
      facts: state.facts,
      night: ctx.night,
      position: deps.position,
      sessions: state.sessions,
      rounds: state.rounds,
      summary: fix.summary,
      runtimeChange: fix.runtimeChange,
      tsconfig: deps.tsconfig,
    });

    const pr = await deps.openPr({
      item: survey.item,
      tree: state.tree,
      parentSha: state.parentSha,
      round,
      tier: state.tier,
      sessionIds: state.sessions,
      summary: fix.summary ?? "",
      card,
    });

    ctx.log({
      role: "gatekeeper",
      type: "pr.opened",
      text: (pr.created ? "opened" : "updated") + " pull request #" + pr.prNumber + " at " + pr.headSha.slice(0, 7),
      item: id,
      step: "gate",
    });

    const checks = await deps.waitChecks(pr.headSha);
    ctx.log({
      role: "gatekeeper",
      type: "checks.result",
      text: "checks " + checks.status + ": " + checks.checks.map((c) => c.name + " " + c.conclusion).join(", "),
      item: id,
      step: "gate",
    });

    const sonar = deps.sonarGate === undefined ? undefined : await deps.sonarGate(pr.prNumber);
    if (sonar !== undefined) {
      ctx.log({
        role: "gatekeeper",
        type: "gate.result",
        text: gateLine(sonar),
        item: id,
        step: "gate",
      });
    }

    const output: GateOutput = {
      tier: state.tier,
      pr: {
        number: pr.prNumber,
        url: pr.url,
        headSha: pr.headSha,
        branch: pr.branch,
      },
      tree: state.tree,
      checks: checks.checks,
      checksStatus: checks.status,
      sonar: sonar === undefined ? undefined : { status: sonar.status, failed: sonar.failed },
      repairRounds: round,
      sessions: state.sessions,
      findings: state.findings,
      reasons: state.reasons,
    };

    if (sonar === undefined || sonar.status !== "ERROR") {
      return output;
    }
    const fixable = fixableIssues(sonar.issues, survey.item.path);
    if (fixable.length === 0 || round >= deps.maxRepairRounds) {
      return output;
    }

    ctx.log({
      role: "gatekeeper",
      type: "repair.requested",
      text: "gatekeeper -> migrator: " + fixable.length + (fixable.length === 1 ? " SonarQube issue in " : " SonarQube issues in ") + survey.item.path,
      item: id,
      step: "gate",
    });

    const repaired = await deps.repair({
      item: survey.item,
      baseSha: survey.baseSha,
      tree: state.tree,
      sessionId: state.sessionId,
      brief: sonarRepairBrief({ path: survey.item.path, failed: sonar.failed, issues: fixable }),
      round: round + 1,
    });

    if (
      repaired.proof === undefined ||
      repaired.tree === undefined ||
      (repaired.proof.view.tier !== "A" && repaired.proof.view.tier !== "B")
    ) {
      return { ...output, reasons: [...output.reasons, "the SonarQube repair did not give a proved change"] };
    }

    state.tier = repaired.proof.view.tier;
    state.facts = repaired.proof.facts;
    state.tree = repaired.tree;
    state.parentSha = pr.headSha;
    if (repaired.sessionId !== undefined && !state.sessions.includes(repaired.sessionId)) {
      state.sessions.push(repaired.sessionId);
      state.sessionId = repaired.sessionId;
    }
    state.rounds.push({ purpose: "SonarQube repair", tier: state.tier });
    state.findings = repaired.proof.view.findings;
    state.reasons = repaired.proof.view.reasons;
  }
}

export async function gateStep(ctx: StepContext, deps: GateStepDeps, id: string): Promise<StepResult> {
  return runStep(ctx, id, "gate", async (state) => {
    const survey = savedOutput(state, "survey", SurveyOutputSchema);
    const fix = savedOutput(state, "fix", FixOutputSchema);
    const prove = savedOutput(state, "prove", ProveOutputSchema);
    const sessions = fix.sessionId === undefined ? [] : [fix.sessionId];

    if (prove.tier === "C" || prove.tier === "BLOCKED" || prove.facts === undefined || fix.tree === undefined) {
      const output: GateOutput = {
        tier: prove.tier,
        checks: [],
        checksStatus: "none",
        repairRounds: 0,
        sessions,
        findings: prove.findings,
        reasons: prove.reasons,
      };
      return {
        output,
        summary: gateSummary(output),
      };
    }

    const output = await gateRounds(ctx, deps, id, survey, fix, {
      tier: prove.tier,
      facts: prove.facts,
      tree: fix.tree,
      parentSha: survey.baseSha,
      rounds: [...fix.rounds],
      sessionId: fix.sessionId,
      findings: prove.findings,
      reasons: prove.reasons,
      sessions,
    });
    return {
      output,
      summary: gateSummary(output),
    };
  });
}
