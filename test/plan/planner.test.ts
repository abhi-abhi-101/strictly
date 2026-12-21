import { describe, it, expect } from "vitest";
import { laneOf, planQueue, applyProposal } from "../../src/plan/planner.js";
import type { WorkItem, StrictFlag } from "../../src/types.js";

function item(id: string, job: WorkItem["job"], path: string, flag?: StrictFlag): WorkItem {
  return {
    id,
    job,
    flag,
    path,
    strictErrors: {},
    shortcuts: [],
    sonarIssues: [],
  };
}

const n1 = item("ratchet:noImplicitAny:lib/a.ts", "ratchet", "lib/a.ts", "noImplicitAny");
const n2 = item("ratchet:noImplicitAny:lib/b.ts", "ratchet", "lib/b.ts", "noImplicitAny");
const n3 = item("ratchet:noImplicitAny:lib/c.ts", "ratchet", "lib/c.ts", "noImplicitAny");
const s1 = item("ratchet:strictNullChecks:lib/d.ts", "ratchet", "lib/d.ts", "strictNullChecks");
const h1 = item("shortcut:lib/e.ts", "shortcut", "lib/e.ts");
const h2 = item("shortcut:lib/a.ts", "shortcut", "lib/a.ts");
const q1 = item("sonar:lib/f.ts", "sonar", "lib/f.ts");
const t1 = item("types:lib/g.ts", "types", "lib/g.ts");

const allItems = [n1, n2, n3, s1, h1, h2, q1, t1];

describe("planner", () => {
  it("gives ratchet items a lane per flag, shortcuts one lane and other items none", () => {
    expect(laneOf(n1)).toBe("ratchet:noImplicitAny");
    expect(laneOf(h1)).toBe("shortcut");
    expect(laneOf(t1)).toBeUndefined();
    expect(laneOf({ ...n1, flag: undefined })).toBeUndefined();
  });

  it("plans queue with default options and interleaving", () => {
    const plan = planQueue(allItems, { maxItems: 10 });
    expect(plan.queue.map((i) => i.id)).toEqual([n1.id, n2.id, h1.id, q1.id, s1.id, n3.id]);
    expect(plan.skipped).toEqual([
      { id: h2.id, reason: "another item already works on lib/a.ts tonight" },
      { id: t1.id, reason: "no lane for job types" },
    ]);
  });

  it("respects maxItems cap and reports extra items as skipped", () => {
    const plan = planQueue(allItems, { maxItems: 3 });
    expect(plan.queue.map((i) => i.id)).toEqual([n1.id, n2.id, h1.id]);
    expect(plan.skipped).toEqual([
      { id: h2.id, reason: "another item already works on lib/a.ts tonight" },
      { id: t1.id, reason: "no lane for job types" },
      { id: q1.id, reason: "over the night's cap of 3 items" },
      { id: s1.id, reason: "over the night's cap of 3 items" },
      { id: n3.id, reason: "over the night's cap of 3 items" },
    ]);
  });

  it("skips items failing past threshold of nights", () => {
    const plan = planQueue(allItems, { maxItems: 10, failedNights: { [n2.id]: 2 } });
    expect(plan.queue.map((i) => i.id)).toEqual([n1.id, n3.id, h1.id, q1.id, s1.id]);
    expect(plan.skipped[0]).toEqual({ id: n2.id, reason: "failed on 2 earlier nights" });
  });

  it("allows custom lanes and skips unlaneable items", () => {
    const plan = planQueue(allItems, {
      maxItems: 10,
      lanes: [{ lane: "shortcut", weight: 1 }],
    });
    expect(plan.queue.map((i) => i.id)).toEqual([h1.id, h2.id]);
    expect(plan.skipped.some((s) => s.reason === "no lane for job ratchet")).toBe(true);
  });

  it("applies a valid proposal and refuses bad orders and hints", () => {
    const baseQueue = [n1, n2, h1];

    const valid = applyProposal(baseQueue, {
      order: [h1.id, n1.id, n2.id],
      hints: { [n1.id]: "Start with the index access." },
    });
    expect(valid.used).toBe(true);
    expect(valid.queue.map((i) => i.id)).toEqual([h1.id, n1.id, n2.id]);
    expect(valid.hints).toEqual({ [n1.id]: "Start with the index access." });

    const invalidOrder = applyProposal(baseQueue, { order: [n1.id, n2.id] });
    expect(invalidOrder.used).toBe(false);
    expect(invalidOrder.reason).toBe("the proposal is not a reordering of the queue");
    expect(invalidOrder.queue).toEqual(baseQueue);

    const duplicateOrder = applyProposal(baseQueue, { order: [n1.id, n1.id, h1.id] });
    expect(duplicateOrder.used).toBe(false);
    expect(duplicateOrder.reason).toBe("the proposal is not a reordering of the queue");

    const unknownHint = applyProposal(baseQueue, {
      order: [h1.id, n1.id, n2.id],
      hints: { other: "x" },
    });
    expect(unknownHint.used).toBe(false);
    expect(unknownHint.reason).toBe("a hint names an unknown item or is longer than 600 characters");

    const longHint = applyProposal(baseQueue, {
      order: [h1.id, n1.id, n2.id],
      hints: { [n1.id]: "a".repeat(601) },
    });
    expect(longHint.used).toBe(false);
    expect(longHint.reason).toBe("a hint names an unknown item or is longer than 600 characters");

    const badShape = applyProposal(baseQueue, "not an object");
    expect(badShape.used).toBe(false);
    expect(badShape.reason).toBe("the proposal does not match the expected shape");
  });
});
