import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { causeOf, nightFacts, type ItemFact, type NightFacts, type PromotionView } from "../../src/report/facts.js";
import { saveQueue } from "../../src/crew/night.js";
import { finishItem, newItemState, recordStep } from "../../src/crew/state.js";
import { RunLog, type EventType } from "../../src/log/runlog.js";
import type { FixOutput } from "../../src/crew/item-steps.js";
import type { ProveOutput } from "../../src/crew/prove-step.js";
import type { GateOutput } from "../../src/crew/gate-step.js";
import type { PromoteOutput } from "../../src/crew/promote-step.js";
import type { CardFacts } from "../../src/gate/evidence-card.js";
import type { ItemStatus, WorkItem } from "../../src/types.js";

const night = "2026-01-05";
const now = new Date("2026-01-05T16:00:00.000Z");
const zero = {
  anyKeyword: 0,
  tsIgnore: 0,
  tsExpectError: 0,
  tsNocheck: 0,
  eslintDisable: 0,
  nosonar: 0,
  doubleCast: 0,
  nonNull: 0,
  definiteAssignment: 0,
  definiteAssignmentDecorated: 0,
  plainCast: 0,
};

type Steps = { fix?: FixOutput; prove?: ProveOutput; gate?: GateOutput; promote?: PromoteOutput };
type Ending = { id: string; status: ItemStatus; reason: string };

describe("night facts", () => {
  let dir: string;
  let stateDir: string;
  let runDir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-facts-"));
    stateDir = path.join(dir, "state");
    runDir = path.join(dir, "runs", night);
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function item(id: string, job: WorkItem["job"], flag?: WorkItem["flag"]): WorkItem {
    return { id, job, ...(flag === undefined ? {} : { flag }), path: "src/" + id + ".ts", strictErrors: {}, shortcuts: [], sonarIssues: [] };
  }

  function queue(items: WorkItem[], skipped: { id: string; reason: string }[]): void {
    saveQueue(stateDir, { night, startedAt: "2026-01-05T15:30:00.000Z", baseSha: "b".repeat(40), items, skipped });
  }

  function finished(queued: WorkItem, steps: Steps, status: ItemStatus, reason: string): void {
    let state = newItemState(night, queued, 1, now);
    for (const step of ["fix", "prove", "gate", "promote"] as const) {
      const output = steps[step];
      if (output !== undefined) {
        state = recordStep(stateDir, state, step, output, now);
      }
    }
    finishItem(stateDir, state, status, reason, now);
  }

  function card(jsChanged: boolean): CardFacts {
    return {
      js: { changed: jsChanged, files: [], diff: "" },
      dts: { changed: false, files: [], diff: "" },
      guardBefore: zero,
      guardAfter: zero,
      guardVerdict: "clean",
      strict: [],
      changedFiles: [],
      reasons: [],
    };
  }

  function fixed(tier: ProveOutput["tier"], requests: number): FixOutput {
    return { status: "proved", tier, rounds: [], requests, daily: false };
  }

  function proved(tier: ProveOutput["tier"], facts: CardFacts | undefined, findings: string[]): ProveOutput {
    return { tier, ...(facts === undefined ? {} : { facts }), findings, reasons: [] };
  }

  function gated(id: string, tier: ProveOutput["tier"], number: number, repairRounds: number, sonar: { status: string; failed: string[] }): GateOutput {
    return {
      tier,
      pr: { number, url: "https://github.com/o/r/pull/" + number, headSha: "a".repeat(40), branch: "strictly/" + id },
      checks: [],
      checksStatus: "passed",
      sonar,
      repairRounds,
      sessions: [],
      findings: [],
      reasons: [],
    };
  }

  function promotions(hashes: string[], valid: boolean): PromotionView {
    return { size: () => hashes.length, list: () => hashes.map((hash) => ({ hash })), verifyChain: () => ({ valid }) };
  }

  function gather(view: PromotionView): NightFacts {
    return nightFacts({ stateDir, runDir, night, promotions: view });
  }

  function endNight(endings: Ending[]): void {
    queue(endings.map((ending) => item(ending.id, "shortcut")), []);
    for (const ending of endings) {
      finished(item(ending.id, "shortcut"), {}, ending.status, ending.reason);
    }
  }

  it("counts outcomes, tiers and requests from the saved item states", () => {
    const a = item("a", "ratchet", "noImplicitAny");
    const b = item("b", "ratchet", "noImplicitAny");
    const c = item("c", "shortcut");
    const d = item("d", "types");
    const e = item("e", "sonar");
    const setAside = [{ id: "f", reason: "an open pull request already covers it" }];
    queue([a, b, c, d, e], setAside);
    finished(a, {
      fix: fixed("A", 7),
      prove: proved("A", card(false), []),
      gate: gated("a", "A", 11, 1, { status: "OK", failed: [] }),
      promote: { status: "merged", prNumber: 11, decision: "promote", reasons: [] },
    }, "merged", "merged pull request #11");
    finished(b, {
      fix: fixed("B", 5),
      prove: proved("B", card(true), []),
      gate: gated("b", "B", 12, 2, { status: "ERROR", failed: ["new_coverage"] }),
      promote: { status: "needs_human", prNumber: 12, decision: "needs_human", reasons: [] },
    }, "needs_human", "the quality gate still fails after two repair rounds");
    finished(c, {
      fix: fixed("C", 3),
      prove: proved("C", undefined, ["the change touches runtime code"]),
      promote: { status: "issue", issueNumber: 13, decision: "issue", reasons: [] },
    }, "issue", "opened issue #13");
    finished(d, { fix: { status: "tirion-failed", rounds: [], requests: 0, daily: true } }, "skipped", "Tirion stopped: rate_limited (daily limit)");
    const facts = gather(promotions([], true));
    const byId = (id: string): ItemFact | undefined => facts.items.find((fact) => fact.id === id);
    expect(facts.counts).toEqual({ merged: 1, needsHuman: 1, issues: 1, skipped: 1, errors: 0, open: 1 });
    expect(facts.tiers).toEqual({ A: 1, B: 1, C: 1, BLOCKED: 0 });
    expect(facts.modelRequests).toBe(15);
    expect(byId("a")).toMatchObject({
      status: "merged",
      flag: "noImplicitAny",
      tier: "A",
      prNumber: 11,
      prUrl: "https://github.com/o/r/pull/11",
      proof: "JavaScript identical, types identical, guard clean",
      guard: "clean",
      repairRounds: 1,
      sonarFailed: [],
      requests: 7,
    });
    expect(byId("b")).toMatchObject({
      proof: "JavaScript changed, types identical, guard clean",
      repairRounds: 2,
      sonarFailed: ["new_coverage"],
      reason: "the quality gate still fails after two repair rounds",
    });
    expect(byId("c")).toMatchObject({ tier: "C", issueNumber: 13, findings: ["the change touches runtime code"] });
    expect(byId("c")).not.toHaveProperty("prNumber");
    expect(byId("e")).toMatchObject({ status: "open", requests: 0 });
    expect(byId("e")).not.toHaveProperty("tier");
    expect(facts.setAside).toEqual(setAside);
    expect(facts.sonarRepairs).toEqual({ items: 2, rounds: 3, merged: 1 });
    expect(facts.strictFilesAdded).toEqual([{ flag: "noImplicitAny", files: 1 }]);
  });

  it("reads times, sessions and restarts from the run log", () => {
    let current = new Date("2026-01-05T15:30:00.000Z");
    const log = RunLog.open(runDir, night, { clock: { now: (): Date => current } });
    function write(time: string, type: EventType, text: string, item?: string): void {
      current = new Date("2026-01-05T" + time + ":00.000Z");
      log.append({ role: "supervisor", type, text, item });
    }
    write("15:30", "night.start", "night 2026-01-05 starts");
    write("15:40", "tirion.session", "Tirion session sess_1 for a", "a");
    write("16:10", "process.stopped", "the shift process stopped");
    write("16:11", "night.resume", "night 2026-01-05 picked up again");
    write("16:12", "auto-restart", "restart 1 of 5 after the shift stopped with exit code 1");
    write("16:20", "tirion.session", "Tirion session sess_2 for b", "b");
    write("19:30", "night.end", "night 2026-01-05 ends");
    log.stop();
    queue([], []);
    const facts = gather(promotions([], true));
    expect(facts.startedAt).toBe("2026-01-05T15:30:00.000Z");
    expect(facts.endedAt).toBe("2026-01-05T19:30:00.000Z");
    expect(facts.hours).toBe(4);
    expect(facts.tirionSessions).toBe(2);
    expect(facts.logIntact).toBe(true);
    expect(facts.untouchedReached).toBe(false);
    expect(facts.restarts.map((r) => r.kind)).toEqual(["process.stopped", "night.resume", "auto-restart"]);
    expect(facts.restarts.map((r) => r.at)).toEqual(["2026-01-05T16:10:00.000Z", "2026-01-05T16:11:00.000Z", "2026-01-05T16:12:00.000Z"]);
  });

  it("groups the night's failures by cause, largest first", () => {
    endNight([
      { id: "p", status: "skipped", reason: "Tirion stopped: rate_limited (daily limit)" },
      { id: "q", status: "error", reason: "the fix step failed: boom" },
      { id: "r", status: "skipped", reason: "Tirion stopped: timed_out" },
      { id: "s", status: "error", reason: "the fix step failed: tsc crashed" },
      { id: "t", status: "error", reason: "the gate step failed: no pull request #4" },
      { id: "u", status: "error", reason: "the fix step failed: out of memory" },
    ]);
    expect(gather(promotions([], true)).failures).toEqual([
      { cause: "the fix step failed", count: 3, example: "q: the fix step failed: boom" },
      { cause: "Tirion stopped", count: 2, example: "p: Tirion stopped: rate_limited (daily limit)" },
      { cause: "the gate step failed", count: 1, example: "t: the gate step failed: no pull request #4" },
    ]);
  });

  it("keeps only three failure causes, in first-seen order when the counts tie", () => {
    endNight(["one", "two", "three", "four", "five"].map((r): Ending => ({ id: "item-" + r, status: "skipped", reason: r })));
    const failures = gather(promotions([], true)).failures;
    expect(failures.map((f) => f.cause)).toEqual(["one", "two", "three"]);
    expect(failures[0]).toEqual({ cause: "one", count: 1, example: "item-one: one" });
  });

  it("reports the promotion ledger's size, chain and last hash", () => {
    expect(gather(promotions(["h1", "h2"], true)).promotions).toEqual({ decisions: 2, chainValid: true, lastHash: "h2" });
    const empty = gather(promotions([], false)).promotions;
    expect(empty).toEqual({ decisions: 0, chainValid: false });
    expect(empty).not.toHaveProperty("lastHash");
  });

  it("gives empty facts for a night that never started", () => {
    const facts = gather(promotions([], true));
    expect(facts.counts).toEqual({ merged: 0, needsHuman: 0, issues: 0, skipped: 0, errors: 0, open: 0 });
    expect(facts.items).toEqual([]);
    expect(facts.setAside).toEqual([]);
    expect(facts.restarts).toEqual([]);
    expect(facts.failures).toEqual([]);
    expect(facts.tirionSessions).toBe(0);
    expect(facts.modelRequests).toBe(0);
    expect(facts).not.toHaveProperty("startedAt");
    expect(facts).not.toHaveProperty("hours");
  });

  it("names the cause of a failure without its details or numbers", () => {
    expect(causeOf("the fix step failed: boom")).toBe("the fix step failed");
    expect(causeOf("opened issue #13")).toBe("opened issue");
    expect(causeOf("no change")).toBe("no change");
    expect(causeOf("Tirion stopped: rate_limited (daily limit)")).toBe("Tirion stopped");
  });
});
