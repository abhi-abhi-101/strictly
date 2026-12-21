import type { EmitResult, Tier } from "../types.js";

export type TierInput = {
  scopeOk: boolean;
  guard: "clean" | "B" | "BLOCKED";
  strictOk: boolean;
  buildOk: boolean;
  emitOk: boolean;
  js: EmitResult;
  dts: EmitResult;
};

export type TierDecision = { tier: Exclude<Tier, "C">; reasons: string[] };

export function decideTier(input: TierInput): TierDecision {
  const blocking: string[] = [];
  if (!input.scopeOk) blocking.push("scope violated");
  if (input.guard === "BLOCKED") blocking.push("guard blocked");
  if (!input.strictOk) blocking.push("strict errors left");
  if (!input.buildOk) blocking.push("build broken");
  if (!input.emitOk) blocking.push("emit failed");

  if (blocking.length > 0) {
    return { tier: "BLOCKED", reasons: blocking };
  }

  const tierB: string[] = [];
  if (input.js === "CHANGED") tierB.push("JavaScript output changed");
  if (input.dts === "CHANGED") tierB.push("declaration output changed");
  if (input.guard === "B") tierB.push("guard caps the tier at B");

  if (tierB.length > 0) {
    return { tier: "B", reasons: tierB };
  }

  return { tier: "A", reasons: [] };
}
