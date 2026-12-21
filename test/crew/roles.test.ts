import { describe, it, expect } from "vitest";
import { STEP_ROLE, handoffText, nextStep, stepText } from "../../src/crew/roles.js";

describe("crew roles", () => {
  it("numbers a step out of six in its log text", () => {
    expect(stepText("fix", "x")).toBe("step 3/6 fix: x");
  });

  it("gives the step after each one, and none after promote", () => {
    expect(nextStep("survey")).toBe("brief");
    expect(nextStep("promote")).toBeUndefined();
  });

  it("writes a handoff as from -> to: summary", () => {
    expect(handoffText("surveyor", "planner", "3 errors")).toBe("surveyor -> planner: 3 errors");
  });

  it("gives both the gate and the promote step to the gatekeeper", () => {
    expect(STEP_ROLE.gate).toBe("gatekeeper");
    expect(STEP_ROLE.promote).toBe("gatekeeper");
  });
});
