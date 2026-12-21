import * as fs from "node:fs";
import * as path from "node:path";
import {
  ToolRegistry,
  OmegaRuntime,
  defineWorkflow,
  inputStep,
  toolStep,
  outputStep,
  AgentWorkflowRunner,
  SqliteOmegaDurableTaskJournalStore,
} from "@future-agi/omega-core";
import type {
  ToolDefinition,
  JsonValue,
  AgentWorkflowCheckpoint,
  AgentWorkflowRunStatus,
} from "@future-agi/omega-core";
import { ITEM_STEPS, readItemState, finishItem, saveCheckpoint, loadCheckpoint, firstUnsavedStep } from "./state.js";
import { STEP_ROLE, stepText } from "./roles.js";
import type { ItemStep } from "./state.js";
import type { StepResult } from "./item-steps.js";
import type { ItemStatus } from "../types.js";
import type { AppendInput } from "../log/runlog.js";

export type ItemSteps = Readonly<Record<ItemStep, (id: string) => Promise<StepResult>>>;

export type ItemRunOptions = {
  night: string;
  stateDir: string;
  journalFile: string;
  attempt: number;
  now: () => Date;
  log: (input: AppendInput) => void;
  deadline?: Date;
};

export type ItemRunResult = {
  status: AgentWorkflowRunStatus;
  resumedFrom: number | undefined;
  itemStatus: ItemStatus | undefined;
};

export function itemRunId(night: string, id: string, attempt: number): string {
  return night + ":" + id + ":a" + attempt;
}

function stepTool(
  step: ItemStep,
  id: string,
  steps: ItemSteps,
  options: ItemRunOptions
): ToolDefinition {
  return {
    name: "item_" + step,
    description: "The " + step + " step of one work item",
    inputSchema: { type: "object", additionalProperties: true },
    annotations: { idempotent: true },
    execute: async (): Promise<JsonValue> => {
      if (options.deadline && step !== "promote" && options.now() >= options.deadline) {
        const state = readItemState(options.stateDir, id);
        const reason = "the item's time box ran out before the " + step + " step";
        if (state && state.status === undefined) {
          finishItem(options.stateDir, state, "skipped", reason, options.now());
        }
        options.log({
          role: "supervisor",
          type: "note",
          text: stepText(step, id) + ": " + reason,
          item: id,
          step,
        });
        return { step, status: "finished", summary: "time box" };
      }

      try {
        const result = await steps[step](id);
        return { step: result.step, status: result.status, summary: result.summary };
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        const state = readItemState(options.stateDir, id);
        if (state && state.status === undefined) {
          finishItem(
            options.stateDir,
            state,
            "error",
            "the " + step + " step failed: " + message,
            options.now()
          );
        }
        options.log({
          role: STEP_ROLE[step],
          type: "note",
          text: stepText(step, id) + " failed: " + message,
          item: id,
          step,
        });
        return { step, status: "error", summary: message };
      }
    },
  };
}

export async function runItemWorkflow(
  steps: ItemSteps,
  id: string,
  options: ItemRunOptions
): Promise<ItemRunResult> {
  const registry = new ToolRegistry({ validateInput: true });
  const nodes = ITEM_STEPS.map((step) => {
    const tool = stepTool(step, id, steps, options);
    registry.register(tool);
    return toolStep(step, tool, { arguments: { item: id } });
  });

  const runtime = new OmegaRuntime({ tools: registry });
  const workflowObj = defineWorkflow({
    id: "strictly-item",
    name: "strictly item",
    steps: [inputStep("input"), ...nodes, outputStep("output")],
  });
  const workflow = workflowObj.workflow;

  fs.mkdirSync(path.dirname(options.journalFile), { recursive: true });
  const journal = await SqliteOmegaDurableTaskJournalStore.open(options.journalFile);

  try {
    const runner = new AgentWorkflowRunner({
      runtime,
      journal: { store: journal, runId: itemRunId(options.night, id, options.attempt) },
      onCheckpoint: (checkpoint: AgentWorkflowCheckpoint) => {
        saveCheckpoint(options.stateDir, id, checkpoint);
      },
    });

    const saved = loadCheckpoint(options.stateDir, id);
    let resumedFrom: number | undefined;
    let status: AgentWorkflowRunStatus;

    if (saved !== undefined && saved.phase !== "finished") {
      resumedFrom = firstUnsavedStep(saved.completedNodeIds);
    }

    if (saved !== undefined && resumedFrom !== undefined) {
      options.log({
        role: "supervisor",
        type: "night.resume",
        text: "picked up again from step " + resumedFrom + " of " + ITEM_STEPS.length,
        item: id,
      });
      status = (await runner.resume(workflow, { input: { item: id } }, { checkpoint: saved })).status;
    } else {
      status = (await runner.run(workflow, { input: { item: id } })).status;
    }

    const state = readItemState(options.stateDir, id);
    const itemStatus = state?.status;
    options.log({
      role: "supervisor",
      type: "item.done",
      text: id + " " + (itemStatus ?? "unfinished") + (state?.reason ? ": " + state.reason : ""),
      item: id,
    });

    return { status, resumedFrom, itemStatus };
  } finally {
    journal.close();
  }
}
