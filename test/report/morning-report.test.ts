import { describe, it, expect } from "vitest";
import type { ItemFact, NightFacts } from "../../src/report/facts.js";
import {
  headline,
  renderReport,
  templateNarrative,
  validateNumbers,
  numbersIn,
} from "../../src/report/morning-report.js";

function facts(): NightFacts {
  const baseItem: ItemFact = {
    id: "a",
    job: "ratchet",
    flag: "noImplicitAny",
    path: "src/a.ts",
    status: "merged",
    findings: [],
    repairRounds: 0,
    sonarFailed: [],
    requests: 9,
  };
  return {
    night: "2026-01-05",
    startedAt: "2026-01-05T15:30:00.000Z",
    endedAt: "2026-01-05T23:30:00.000Z",
    hours: 8,
    untouchedHours: 6.5,
    untouchedReached: true,
    logIntact: true,
    counts: { merged: 2, needsHuman: 1, issues: 1, skipped: 0, errors: 0, open: 0 },
    tiers: { A: 2, B: 1, C: 1, BLOCKED: 0 },
    items: [
      {
        ...baseItem,
        tier: "A",
        prNumber: 11,
        prUrl: "https://github.com/o/r/pull/11",
        proof: "JavaScript identical, types identical, guard clean",
        repairRounds: 1,
        sonarFailed: ["new_coverage"],
      },
      {
        ...baseItem,
        id: "b",
        path: "src/b.ts",
        tier: "A",
        prNumber: 12,
        prUrl: "https://github.com/o/r/pull/12",
        proof: "JavaScript identical, types identical, guard clean",
        requests: 8,
      },
      {
        ...baseItem,
        id: "c",
        path: "src/c.ts",
        status: "needs_human",
        tier: "B",
        prNumber: 13,
        prUrl: "https://github.com/o/r/pull/13",
        reason: "the JavaScript output changed",
        requests: 6,
      },
      {
        ...baseItem,
        id: "d",
        path: "src/d.ts",
        status: "issue",
        tier: "C",
        issueNumber: 14,
        findings: ["the change touches runtime code"],
        requests: 3,
      },
    ],
    setAside: [],
    modelRequests: 26,
    tirionSessions: 4,
    restarts: [],
    sonarRepairs: { items: 1, rounds: 1, merged: 1 },
    strictFilesAdded: [{ flag: "noImplicitAny", files: 2 }],
    promotions: { decisions: 3, chainValid: true, lastHash: "9f2c4e8a1b7d3c5e" },
    failures: [],
  };
}

describe("morning report", () => {
  it("writes the headline from the counts", () => {
    expect(headline(facts())).toBe("2 fixes merged on their own, 1 waiting for you and 1 we could not do safely.");
    const f = facts();
    f.counts = { merged: 0, needsHuman: 0, issues: 0, skipped: 0, errors: 0, open: 0 };
    expect(headline(f)).toBe("Nothing finished tonight.");
    f.counts.merged = 1;
    expect(headline(f)).toBe("1 fix merged on its own.");
  });

  it("renders the report from the facts", () => {
    const r = renderReport(facts(), { text: "A steady night.", source: "reporter" });
    expect(r.startsWith("# Morning report: night of 2026-01-05\n\n2 fixes merged")).toBe(true);
    expect(r).toContain("- [#11](https://github.com/o/r/pull/11) src/a.ts: JavaScript identical, types identical, guard clean");
    expect(r).toContain("- [#13](https://github.com/o/r/pull/13) src/c.ts (tier B): the JavaScript output changed");
    expect(r).toContain("- src/d.ts (issue #14): the change touches runtime code");
    expect(r).toContain("- src/a.ts: 1 repair round (new_coverage), then merged");
    expect(r).toContain("- No fix tried to cheat tonight.");
    expect(r).toContain("| Waiting for you | 1 |");
    expect(r).toContain("| Model requests | 26 |");
    expect(r).toContain("| Hours worked | 8 |");
    expect(r).toContain("- Promotion ledger: 3 decisions, chain valid, last hash 9f2c4e8a1b7d");
    expect(r).toContain("- The queue is empty.");
    expect(r).toContain("- Nothing went wrong.");
    expect(r).toContain("## Every item");
    expect(r).toContain("- c: needs_human (the JavaScript output changed)");
    expect(r.endsWith("every number in it was checked against them.\n")).toBe(true);
  });

  it("links a pull request only when it has one", () => {
    const f = facts();
    f.items[1].prUrl = undefined;
    f.items[2].prNumber = undefined;
    const r = renderReport(f, { text: "A steady night.", source: "template" });
    expect(r).toContain("- #12 src/b.ts: JavaScript identical, types identical, guard clean");
    expect(r).toContain("- (no pull request) src/c.ts (tier B): the JavaScript output changed");
  });

  it("says why a pull request waits without repeating its number or its tier", () => {
    const f = facts();
    f.items[2].reason = "pull request #13 needs a person: tier B needs review";
    const r = renderReport(f, { text: "A quiet night.", source: "template" });
    expect(r).toContain("- [#13](https://github.com/o/r/pull/13) src/c.ts: tier B needs review");
    expect(r).toContain("- c: needs_human (pull request #13 needs a person: tier B needs review)");
  });

  it("lists only the fixes the guard blocked as cheats", () => {
    const f = facts();
    const blocked: ItemFact = {
      id: "e",
      job: "shortcut",
      path: "src/e.ts",
      status: "issue",
      tier: "BLOCKED",
      issueNumber: 15,
      findings: ["a new ts-ignore comment"],
      repairRounds: 0,
      sonarFailed: [],
      requests: 5,
    };
    f.items.push({ ...blocked, guard: "BLOCKED" });
    f.items.push({ ...blocked, id: "f", path: "src/f.ts", guard: "clean", findings: ["build: src/f.ts went from 0 to 2 errors"] });
    const r = renderReport(f, { text: "A night.", source: "reporter" });
    expect(r).toContain("## Cheats blocked\n- src/e.ts: a new ts-ignore comment\n\n");
    expect(r).not.toContain("- src/f.ts: build");
  });

  it("says how many items wait for later nights when the queue is done", () => {
    const f = facts();
    const reason = "over the night's cap of 3 items";
    f.setAside = [{ id: "x", reason }, { id: "y", reason }];
    const r = renderReport(f, { text: "A night.", source: "reporter" });
    expect(r).toContain("- Tonight's queue is done. 2 items were set aside for later nights.");
    expect(r).not.toContain("- The queue is empty.");
  });

  it("says what went wrong", () => {
    const f = facts();
    f.failures = [{ cause: "Tirion stopped", count: 2, example: "e: Tirion stopped: timed_out" }];
    f.restarts = [{ at: "2026-01-05T18:00:00.000Z", kind: "process.stopped", text: "process stopped" }];
    f.logIntact = false;
    f.untouchedReached = false;
    const r = renderReport(f, { text: "A rough night.", source: "reporter" });
    expect(r).toContain("- Tirion stopped: 2 items (for example e: Tirion stopped: timed_out)");
    expect(r).toContain("- process.stopped at 2026-01-05T18:00:00.000Z: process stopped");
    expect(r).toContain("npm run verify-run -- runs/2026-01-05");
    expect(r).toContain("- The crew did not reach its untouched mark tonight.");
    expect(r).not.toContain("- Nothing went wrong.");
  });

  it("marks a template paragraph as such", () => {
    const r = renderReport(facts(), { text: templateNarrative(facts()), source: "template" });
    expect(r.endsWith("comes from a fixed template.\n")).toBe(true);
  });

  it("builds the template paragraph only from numbers in the facts", () => {
    const f = facts();
    expect(validateNumbers(templateNarrative(f), f)).toEqual([]);
    f.tirionSessions = 1;
    f.modelRequests = 1;
    f.failures = [{ cause: "Tirion stopped", count: 1, example: "e: Tirion stopped" }];
    f.restarts = [{ at: "2026-01-05T18:00:00.000Z", kind: "process.stopped", text: "process stopped" }];
    expect(validateNumbers(templateNarrative(f), f)).toEqual([]);
    const text = templateNarrative(f);
    expect(text).toContain("Tirion ran 1 session and used 1 model request.");
    expect(text).toContain("cut off 1 time");
  });

  it("accepts a paragraph whose numbers all come from the facts", () => {
    const text = "We merged 2 fixes, #11 and #12, after 26 model requests over 8 hours; 1 is waiting for you.";
    expect(validateNumbers(text, facts())).toEqual([]);
  });

  it("catches an invented number", () => {
    expect(validateNumbers("We merged 2 fixes and saved 40 hours.", facts())).toEqual(["40"]);
  });

  it("catches a changed number", () => {
    expect(validateNumbers("We merged 7 fixes.", facts())).toEqual(["7"]);
  });

  it("catches a number from another night", () => {
    expect(validateNumbers("Pull request #212 from yesterday is still open.", facts())).toEqual(["212"]);
  });

  it("does not take numbers from the ledger hash or the links", () => {
    const f = facts();
    f.promotions.lastHash = "777";
    f.items[0].prUrl = "https://github.com/o/r/pull/888";
    expect(validateNumbers("Numbers 777 and 888.", f)).toEqual(["777", "888"]);
  });

  it("treats 05 and 5 as the same number", () => {
    expect(validateNumbers("The night of the 5th.", facts())).toEqual([]);
    expect(numbersIn("05 and 1.50")).toEqual(["5", "1.5"]);
  });

  it("catches numbers written in words", () => {
    expect(validateNumbers("Forty-nine items were set aside and two merged.", facts())).toEqual(["Forty-nine", "two"]);
  });

  it("leaves words that only contain a number word alone", () => {
    expect(validateNumbers("Someone often found none of them.", facts())).toEqual([]);
  });

  it("accepts the counts that the report's own table shows", () => {
    const f = facts();
    f.setAside = Array.from({ length: 124 }, () => ({ id: "s", reason: "another item already works on src/x.ts tonight" }));
    f.counts.skipped = 30;
    f.counts.errors = 7;
    expect(validateNumbers("124 items were set aside, the queue held 4 and 37 stopped early.", f)).toEqual([]);
  });
});
