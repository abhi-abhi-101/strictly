import { ITEM_STEPS, type ItemStep } from "./state.js";

export type Role =
  | "surveyor"
  | "planner"
  | "migrator"
  | "prover"
  | "gatekeeper"
  | "reviewer"
  | "reporter"
  | "supervisor";

export const STEP_ROLE: Readonly<Record<ItemStep, Role>> = {
  survey: "surveyor",
  brief: "planner",
  fix: "migrator",
  prove: "prover",
  gate: "gatekeeper",
  promote: "gatekeeper",
};

export function stepNumber(step: ItemStep): number {
  return ITEM_STEPS.indexOf(step) + 1;
}

export function nextStep(step: ItemStep): ItemStep | undefined {
  const index = ITEM_STEPS.indexOf(step);
  if (index < 0 || index >= ITEM_STEPS.length - 1) {
    return undefined;
  }
  return ITEM_STEPS[index + 1];
}

export function stepText(step: ItemStep, itemId: string): string {
  return "step " + stepNumber(step) + "/" + ITEM_STEPS.length + " " + step + ": " + itemId;
}

export function handoffText(from: Role, to: Role, summary: string): string {
  return from + " -> " + to + ": " + summary;
}
