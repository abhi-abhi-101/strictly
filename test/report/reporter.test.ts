import { describe, it, expect, afterEach, beforeEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import type { NightFacts } from "../../src/report/facts.js";
import { reporterTask, cleanReply, writeNarrative, type ReporterSetup } from "../../src/report/reporter.js";
import { templateNarrative } from "../../src/report/morning-report.js";

function facts(): NightFacts {
  return {
    night: "2026-01-05",
    untouchedHours: 0,
    untouchedReached: false,
    logIntact: true,
    counts: { merged: 2, needsHuman: 1, issues: 0, skipped: 0, errors: 0, open: 0 },
    tiers: { A: 2, B: 1, C: 0, BLOCKED: 0 },
    items: [],
    setAside: [],
    modelRequests: 12,
    tirionSessions: 3,
    restarts: [],
    sonarRepairs: { items: 0, rounds: 0, merged: 0 },
    strictFilesAdded: [],
    promotions: { decisions: 3, chainValid: true },
    failures: [],
  };
}

function setup(dir: string, turns: object[]): ReporterSetup {
  fs.writeFileSync(path.join(dir, "script.json"), JSON.stringify({ turns }));
  return {
    workDir: path.join(dir, "reporter"),
    settingsPath: path.join(dir, "reporter.toml"),
    model: "gemini-test",
    maxRequests: 3,
    timeoutSec: 30,
    command: process.execPath,
    commandArgs: [path.resolve("test/fake-tirion.ts"), "--fake-script", path.join(dir, "script.json")],
  };
}

describe("reporter", { timeout: 60000 }, () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-reporter-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("uses the Reporter's paragraph when its numbers check out", async () => {
    const turns = [{ scenario: "ok", reply: "2 fixes merged on their own and 1 is waiting for you." }];
    const result = await writeNarrative(facts(), setup(tmpDir, turns));
    expect(result.narrative).toEqual({ text: "2 fixes merged on their own and 1 is waiting for you.", source: "reporter" });
    expect(result.attempts).toBe(1);
    expect(result.requests).toBe(3);
    expect(result.sessions).toEqual(["sess_fake0001"]);
    expect(result.problem).toBeUndefined();
  });

  it("asks once more when a number is not in the facts", async () => {
    const turns = [
      { scenario: "ok", reply: "We merged 40 fixes." },
      { scenario: "ok", reply: "We merged 2 fixes." },
    ];
    const result = await writeNarrative(facts(), setup(tmpDir, turns));
    expect(result.narrative.source).toBe("reporter");
    expect(result.narrative.text).toBe("We merged 2 fixes.");
    expect(result.attempts).toBe(2);
    expect(result.requests).toBe(6);
  });

  it("falls back to the template after two bad answers", async () => {
    const turns = [
      { scenario: "ok", reply: "We merged 40 fixes." },
      { scenario: "ok", reply: "We merged 41 fixes." },
    ];
    const result = await writeNarrative(facts(), setup(tmpDir, turns));
    expect(result.narrative).toEqual({ text: templateNarrative(facts()), source: "template" });
    expect(result.attempts).toBe(2);
    expect(result.problem).toContain("numbers that are not in the facts: 41");
  });

  it("asks once more when a number is written in words", async () => {
    const turns = [
      { scenario: "ok", reply: "Forty-nine items were set aside." },
      { scenario: "ok", reply: "2 fixes merged on their own." },
    ];
    const result = await writeNarrative(facts(), setup(tmpDir, turns));
    expect(result.narrative).toEqual({ text: "2 fixes merged on their own.", source: "reporter" });
    expect(result.attempts).toBe(2);
  });

  it("falls back to the template when a forbidden word stays in", async () => {
    const turns = [
      { scenario: "ok", reply: "2 fixes merged successfully." },
      { scenario: "ok", reply: "2 fixes were successfully merged." },
    ];
    const result = await writeNarrative(facts(), setup(tmpDir, turns));
    expect(result.narrative.source).toBe("template");
    expect(result.attempts).toBe(2);
    expect(result.problem).toBe("words the rules forbid: successfully");
  });

  it("falls back to the template when Tirion cannot run", async () => {
    const turns = [{ scenario: "ratelimit" }];
    const result = await writeNarrative(facts(), setup(tmpDir, turns));
    expect(result.narrative.source).toBe("template");
    expect(result.attempts).toBe(1);
    expect(result.problem).toBe("the Reporter agent stopped: rate_limited");
  });

  it("falls back to the template on an empty reply", async () => {
    const result = await writeNarrative(facts(), setup(tmpDir, [{ scenario: "ok", reply: "" }]));
    expect(result.narrative.source).toBe("template");
    expect(result.problem).toBe("the Reporter agent gave an empty reply");
  });

  it("turns a long reply into a retry", async () => {
    const turns = [
      { scenario: "ok", reply: "word ".repeat(400) },
      { scenario: "ok", reply: "A quiet night." },
    ];
    const result = await writeNarrative(facts(), setup(tmpDir, turns));
    expect(result.narrative.text).toBe("A quiet night.");
    expect(result.narrative.source).toBe("reporter");
    expect(result.attempts).toBe(2);
  });

  it("gives the agent the rules and the facts", () => {
    const task = reporterTask(facts(), []);
    expect(task).toContain("Use only numbers that appear in the facts below");
    expect(task).toContain("an engineer's status note");
    expect(task).toContain("Never use these words: successfully, steady, committed, efforts.");
    expect(task).toContain(JSON.stringify({ ...facts(), setAside: 0 }, null, 2));
    expect(task).not.toContain("Your last paragraph");
    const taskRetry = reporterTask(facts(), ["40", "seven"], ["successfully"]);
    expect(taskRetry).toContain(
      "Your last paragraph used numbers that are not in the facts or are written in words: 40, seven. " +
        "Write it again with digits from the facts only."
    );
    expect(taskRetry).toContain("Your last paragraph used words the rules forbid: successfully. Write it again without them.");
  });

  it("shows the agent how many items were set aside instead of the whole list", () => {
    const task = reporterTask({ ...facts(), setAside: [{ id: "x", reason: "over the night's cap of 2 items" }] }, []);
    expect(task).toContain("\"setAside\": 1");
    expect(task).not.toContain("over the night's cap");
  });

  it("cleans the reply into one paragraph", () => {
    expect(cleanReply("```\nTwo lines\nof text.\n```")).toBe("Two lines of text.");
    expect(cleanReply("  First part.\n\nSecond part.  ")).toBe("First part. Second part.");
  });
});
