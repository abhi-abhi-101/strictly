import { z } from "zod";
import { chooseAction, type Action, type Locks, type Verdict } from "../gate/promotion.js";
import type { PromoteInput, PromoteResult } from "../gate/promote.js";
import { SurveyOutputSchema, runStep, savedOutput, type StepContext, type StepResult } from "./item-steps.js";
import { GateOutputSchema, type GateOutput } from "./gate-step.js";

export const PromoteOutputSchema = z.object({
  status: z.enum(["merged", "needs_human", "issue"]),
  prNumber: z.number().optional(),
  issueNumber: z.number().optional(),
  mergeSha: z.string().optional(),
  decision: z.string(),
  reasons: z.array(z.string())
});

export type PromoteOutput = z.infer<typeof PromoteOutputSchema>;

export type PromoteStepDeps = {
  decide: (itemId: string, headSha: string, locks: Locks) => Verdict;
  headTree: (headSha: string) => Promise<string>;
  mergesSoFar: () => number;
  maxMerges: number;
  proofCheck: string;
  promote: (input: PromoteInput) => Promise<PromoteResult>;
};

export function locksOf(gate: GateOutput, proofCheck: string): Locks {
  const ci = gate.checks.find((c) => c.name === proofCheck);
  const checksPassed = gate.checksStatus === "passed";
  const ciProof =
    ci === undefined
      ? undefined
      : {
          passed: ci.conclusion === "success" && checksPassed && gate.tier === "A",
          detail: proofCheck + " " + ci.conclusion + ", tier " + gate.tier + (checksPassed ? "" : ", checks " + gate.checksStatus)
        };
  const sonarGate =
    gate.sonar === undefined
      ? undefined
      : {
          passed: gate.sonar.status === "OK",
          detail:
            "quality gate " +
            gate.sonar.status +
            (gate.sonar.failed.length > 0 ? ": " + gate.sonar.failed.join("; ") : "")
        };
  return { ciProof, sonarGate };
}

export function missingEvidence(locks: Locks, proofCheck: string): string[] {
  const missing: string[] = [];
  if (locks.ciProof === undefined) {
    missing.push("no " + proofCheck + " check ran on the head");
  }
  if (locks.sonarGate === undefined) {
    missing.push("SonarQube is not set up for the target");
  }
  return missing;
}

export function promoteSummary(result: PromoteResult): string {
  switch (result.status) {
    case "merged":
      return "merged pull request #" + result.prNumber;
    case "needs_human":
      return (result.prNumber === undefined ? "the change" : "pull request #" + result.prNumber) + " needs a person: " + result.reasons.join("; ");
    case "issue":
      return (result.created ? "opened issue #" : "updated issue #") + result.issueNumber;
  }
}

export async function promoteStep(
  ctx: StepContext,
  deps: PromoteStepDeps,
  id: string
): Promise<StepResult> {
  return runStep(ctx, id, "promote", async (state) => {
    const survey = savedOutput(state, "survey", SurveyOutputSchema);
    const gate = savedOutput(state, "gate", GateOutputSchema);

    let action: Action;
    let result: PromoteResult;
    let decision: string;

    if (gate.pr === undefined) {
      action = { action: "issue", reasons: ["tier " + gate.tier, ...gate.reasons] };
      result = await deps.promote({
        item: survey.item,
        tier: gate.tier,
        action,
        round: 0,
        findings: gate.findings,
        sessions: gate.sessions
      });
      decision = "issue";
    } else {
      const locks = locksOf(gate, deps.proofCheck);
      const verdict = deps.decide(survey.item.id, gate.pr.headSha, locks);
      ctx.log({
        role: "gatekeeper",
        type: "promotion.decision",
        text: "promotion kernel: " + verdict.decision + (verdict.reasonCodes.length > 0 ? " (" + verdict.reasonCodes.join(", ") + ")" : ""),
        item: id,
        step: "promote"
      });
      const provenanceOk = gate.tree !== undefined && (await deps.headTree(gate.pr.headSha)) === gate.tree;
      const chosen = chooseAction({
        tier: gate.tier,
        verdict,
        provenanceOk,
        mergesSoFar: deps.mergesSoFar(),
        maxMerges: deps.maxMerges
      });
      const missing = missingEvidence(locks, deps.proofCheck);
      action = chosen.action === "merge" && missing.length > 0 ? { action: "needs-human", reasons: missing } : chosen;
      result = await deps.promote({
        item: survey.item,
        tier: gate.tier,
        action,
        round: gate.repairRounds,
        pr: { number: gate.pr.number, headSha: gate.pr.headSha },
        gate: { headSha: gate.pr.headSha, checks: gate.checks, sonar: gate.sonar },
        findings: gate.findings,
        sessions: gate.sessions
      });
      decision = verdict.decision;
    }

    const summary = promoteSummary(result);
    if (result.status === "merged") {
      ctx.log({
        role: "gatekeeper",
        type: "pr.merged",
        text: summary,
        item: id,
        step: "promote"
      });
    }

    const output: PromoteOutput = {
      status: result.status,
      prNumber: result.status === "merged" || result.status === "needs_human" ? result.prNumber : undefined,
      issueNumber: result.status === "issue" ? result.issueNumber : undefined,
      mergeSha: result.status === "merged" ? result.mergeSha : undefined,
      decision,
      reasons: action.reasons
    };

    return {
      output,
      summary,
      finish: {
        status: result.status,
        reason: summary
      }
    };
  });
}
