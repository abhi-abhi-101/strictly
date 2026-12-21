import { z } from "zod";
import type { WorkItem } from "../types.js";
import type { ProofView } from "../migrate/fix-loop.js";
import type { CardFacts } from "../gate/evidence-card.js";
import { SurveyOutputSchema, FixOutputSchema, savedOutput, runStep, type StepContext, type StepResult } from "./item-steps.js";

const GuardCountsSchema = z.object({
  anyKeyword: z.number(),
  tsIgnore: z.number(),
  tsExpectError: z.number(),
  tsNocheck: z.number(),
  eslintDisable: z.number(),
  nosonar: z.number(),
  doubleCast: z.number(),
  nonNull: z.number(),
  definiteAssignment: z.number(),
  definiteAssignmentDecorated: z.number(),
  plainCast: z.number(),
});

const EmitFactsSchema = z.object({
  changed: z.boolean(),
  files: z.array(z.string()),
  diff: z.string(),
});

export const CardFactsSchema = z.object({
  js: EmitFactsSchema,
  dts: EmitFactsSchema,
  guardBefore: GuardCountsSchema,
  guardAfter: GuardCountsSchema,
  guardVerdict: z.string(),
  strict: z.array(z.object({ flag: z.string(), before: z.number(), after: z.number() })),
  changedFiles: z.array(z.string()),
  reasons: z.array(z.string()),
});

export const ProveOutputSchema = z.object({
  tier: z.enum(["A", "B", "C", "BLOCKED"]),
  facts: CardFactsSchema.optional(),
  findings: z.array(z.string()),
  reasons: z.array(z.string()),
});
export type ProveOutput = z.infer<typeof ProveOutputSchema>;

export type ProofFacts = { view: ProofView; facts: CardFacts };

export type ProveStepDeps = {
  prove: (input: { item: WorkItem; baseSha: string; tree: string }) => Promise<ProofFacts>;
};

export function proveSummary(output: ProveOutput): string {
  if (output.reasons.length === 0) {
    return "tier " + output.tier;
  }
  return "tier " + output.tier + ": " + output.reasons.join("; ");
}

export async function proveStep(ctx: StepContext, deps: ProveStepDeps, id: string): Promise<StepResult> {
  return runStep(ctx, id, "prove", async (state) => {
    const survey = savedOutput(state, "survey", SurveyOutputSchema);
    const fix = savedOutput(state, "fix", FixOutputSchema);
    if (fix.status !== "proved" || fix.tree === undefined) {
      const output: ProveOutput = {
        tier: "C",
        findings: [],
        reasons: ["Tirion made no change"],
      };
      return {
        output,
        summary: proveSummary(output),
      };
    }
    const { view, facts } = await deps.prove({
      item: survey.item,
      baseSha: survey.baseSha,
      tree: fix.tree,
    });
    const output: ProveOutput = {
      tier: view.tier,
      facts,
      findings: view.findings,
      reasons: view.reasons,
    };
    return {
      output,
      summary: proveSummary(output),
    };
  });
}
