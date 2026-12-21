import { z } from "zod";
import type { AppendInput } from "../log/runlog.js";
import type { ItemStatus, WorkItem } from "../types.js";
import { STEP_ROLE, handoffText, nextStep, stepText } from "./roles.js";
import { WorkItemSchema, finishItem, readItemState, recordStep, type ItemState, type ItemStep } from "./state.js";

export type StepContext = {
  night: string;
  stateDir: string;
  now: () => Date;
  log: (input: AppendInput) => void;
};

export type StepResult = {
  step: ItemStep;
  status: "done" | "saved" | "finished";
  summary: string;
};

export const SurveyOutputSchema = z.object({
  baseSha: z.string().regex(/^[0-9a-f]{40}$/),
  item: WorkItemSchema,
});
export type SurveyOutput = z.infer<typeof SurveyOutputSchema>;

export const BriefOutputSchema = z.object({
  text: z.string().min(1),
});
export type BriefOutput = z.infer<typeof BriefOutputSchema>;

export function savedOutput<T>(state: ItemState, step: ItemStep, schema: z.ZodType<T>): T {
  const parsed = schema.safeParse(state.steps[step]);
  if (!parsed.success) {
    throw new Error("item " + state.id + ": the " + step + " step has no valid saved output");
  }
  return parsed.data;
}

type StepWork = {
  output: unknown;
  summary: string;
  finish?: {
    status: ItemStatus;
    reason: string;
  };
};

async function runStep(
  ctx: StepContext,
  id: string,
  step: ItemStep,
  work: (state: ItemState) => Promise<StepWork>
): Promise<StepResult> {
  const state = readItemState(ctx.stateDir, id);
  if (state === undefined) {
    throw new Error("no saved state for item " + id);
  }
  if (state.status !== undefined) {
    return { step, status: "finished", summary: "item already " + state.status };
  }
  if (state.steps[step] !== undefined) {
    return { step, status: "saved", summary: "already saved" };
  }

  const role = STEP_ROLE[step];
  ctx.log({
    role,
    type: "step.start",
    text: stepText(step, id),
    item: id,
    step,
  });

  const result = await work(state);
  const saved = recordStep(ctx.stateDir, state, step, result.output, ctx.now());
  if (result.finish !== undefined) {
    finishItem(ctx.stateDir, saved, result.finish.status, result.finish.reason, ctx.now());
  }

  ctx.log({
    role,
    type: "step.done",
    text: stepText(step, id) + " done: " + result.summary,
    item: id,
    step,
  });

  const next = nextStep(step);
  if (result.finish === undefined && next !== undefined && STEP_ROLE[next] !== role) {
    ctx.log({
      role,
      type: "handoff",
      text: handoffText(role, STEP_ROLE[next], result.summary),
      item: id,
      step,
    });
  }

  return { step, status: "done", summary: result.summary };
}

export function workSummary(item: WorkItem): string {
  if (item.job === "ratchet") {
    const flag = item.flag ?? "noImplicitAny";
    let sum = 0;
    for (const count of Object.values(item.strictErrors)) {
      sum += count;
    }
    return sum + " " + flag + " errors";
  }
  if (item.job === "shortcut") {
    return item.shortcuts.length + " shortcuts";
  }
  if (item.job === "sonar") {
    return item.sonarIssues.length + " SonarQube issues";
  }
  return "work on " + item.path;
}

export type SurveyDeps = {
  baseSha: () => Promise<string>;
  surveyItem: (item: WorkItem, baseSha: string) => Promise<WorkItem | undefined>;
};

export async function surveyStep(
  ctx: StepContext,
  deps: SurveyDeps,
  id: string
): Promise<StepResult> {
  return runStep(ctx, id, "survey", async (state) => {
    const baseSha = await deps.baseSha();
    const fresh = await deps.surveyItem(state.item, baseSha);
    if (fresh === undefined) {
      const summary = "nothing left to fix at " + baseSha.slice(0, 7);
      return {
        output: { baseSha, item: state.item },
        summary,
        finish: { status: "skipped", reason: summary },
      };
    }
    const summary = workSummary(fresh) + " at " + baseSha.slice(0, 7);
    return {
      output: { baseSha, item: fresh },
      summary,
    };
  });
}

export type BriefDeps = {
  brief: (item: WorkItem) => string;
};

export async function briefStep(
  ctx: StepContext,
  deps: BriefDeps,
  id: string
): Promise<StepResult> {
  return runStep(ctx, id, "brief", async (state) => {
    const survey = savedOutput(state, "survey", SurveyOutputSchema);
    const text = deps.brief(survey.item);
    const summary = "brief of " + text.split("\n").length + " lines for " + survey.item.path;
    return {
      output: { text },
      summary,
    };
  });
}
