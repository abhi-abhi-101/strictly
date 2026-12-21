import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import type { PromotionView } from "../../src/report/facts.js";
import { postReport, type ReportPoster } from "../../src/report/publish.js";
import { morningReport } from "../../src/report/morning.js";
import { saveQueue } from "../../src/crew/night.js";
import { Ledger } from "../../src/ledger/ledger.js";
import type { Issue } from "../../src/github/client.js";
import type { ReporterSetup } from "../../src/report/reporter.js";

describe("morning report delivery", { timeout: 60000 }, () => {
  let dir: string;
  let stateDir: string;
  let runDir: string;
  let night: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-morning-"));
    stateDir = path.join(dir, "state");
    runDir = path.join(dir, "runs", "2026-01-05");
    night = "2026-01-05";
    saveQueue(stateDir, {
      night,
      startedAt: "2026-01-05T15:30:00.000Z",
      baseSha: "b".repeat(40),
      items: [],
      skipped: [],
    });
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const promotions: PromotionView = {
    size: () => 0,
    list: () => [],
    verifyChain: () => ({ valid: true }),
  };

  const fakeGitHub = (): ReportPoster["github"] & {
    finds: string[];
    updates: { n: number; body: string }[];
  } => {
    const finds: string[] = [];
    const updates: { n: number; body: string }[] = [];
    return {
      finds,
      updates,
      findOrCreateIssue: async (marker: string, title: string) => {
        finds.push(title);
        const created = finds.length === 1;
        const issue: Issue = {
          number: 7,
          title,
          html_url: "https://github.test/issues/7",
          state: "open",
        };
        return { issue, created };
      },
      updateIssue: async (n: number, input: { title?: string; body?: string; state?: "open" | "closed" }) => {
        updates.push({ n, body: input.body ?? "" });
        const issue: Issue = {
          number: n,
          title: "t",
          html_url: "https://github.test/issues/" + n,
          state: "open",
        };
        return issue;
      },
    };
  };

  it("writes the report and its facts next to the run log", async () => {
    const notes: string[] = [];
    const result = await morningReport({
      night,
      stateDir,
      runDir,
      promotions,
      log: (t) => notes.push(t),
    });
    expect(result.file).toBe(path.join(runDir, "report.md"));
    const content = fs.readFileSync(result.file, "utf8");
    expect(content.startsWith("# Morning report: night of 2026-01-05\n")).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(runDir, "facts.json"), "utf8"))).toMatchObject({
      night: "2026-01-05",
    });
    expect(result.narrative.source).toBe("template");
    expect(result.requests).toBe(0);
    expect(result).not.toHaveProperty("url");
    expect(notes).toEqual([
      "the report uses the template paragraph: the Reporter agent is off",
    ]);
  });

  it("lets the Reporter agent write the paragraph when it is set up", async () => {
    fs.writeFileSync(
      path.join(dir, "script.json"),
      JSON.stringify({
        turns: [{ scenario: "ok", reply: "A quiet night with nothing merged." }],
      })
    );
    const reporter: ReporterSetup = {
      workDir: path.join(runDir, "reporter"),
      settingsPath: path.join(dir, "reporter.toml"),
      model: "gemini-test",
      maxRequests: 3,
      timeoutSec: 30,
      command: process.execPath,
      commandArgs: [
        path.resolve("test/fake-tirion.ts"),
        "--fake-script",
        path.join(dir, "script.json"),
      ],
    };
    const notes: string[] = [];
    const result = await morningReport({
      night,
      stateDir,
      runDir,
      promotions,
      reporter,
      log: (t) => notes.push(t),
    });
    expect(result.narrative).toEqual({
      text: "A quiet night with nothing merged.",
      source: "reporter",
    });
    expect(result.requests).toBe(3);
    const reportContent = fs.readFileSync(result.file, "utf8");
    expect(reportContent.includes("A quiet night with nothing merged.")).toBe(
      true
    );
    expect(reportContent.includes("written by the Reporter agent")).toBe(true);
    expect(notes.length).toBe(1);
    expect(
      notes[0].startsWith(
        "the Reporter agent wrote the paragraph in 1 try and 3 model requests"
      )
    ).toBe(true);
  });

  it("posts the report as one issue and updates it on a second run", async () => {
    const github = fakeGitHub();
    const ledger = Ledger.open(path.join(dir, "ledger.db"));
    const first = await morningReport({
      night,
      stateDir,
      runDir,
      promotions,
      poster: { github, ledger },
    });
    const second = await morningReport({
      night,
      stateDir,
      runDir,
      promotions,
      poster: { github, ledger },
    });
    expect(first.url).toBe("https://github.test/issues/7");
    expect(second.url).toBe("https://github.test/issues/7");
    expect(github.finds).toEqual([
      "Strictly morning report 2026-01-05",
      "Strictly morning report 2026-01-05",
    ]);
    expect(github.updates.length).toBe(1);
    expect(github.updates[0].n).toBe(7);
    expect(github.updates[0].body).toBe(
      fs.readFileSync(second.file, "utf8")
    );
    const effect = ledger.getEffect("report-issue:2026-01-05");
    expect(effect?.state).toBe("done");
    expect(effect?.result).toEqual({
      number: 7,
      url: "https://github.test/issues/7",
    });
    ledger.close();
  });

  it("posts through postReport with the night in the title", async () => {
    const github = fakeGitHub();
    const ledger = Ledger.open(path.join(dir, "ledger.db"));
    const url = await postReport(
      { github, ledger },
      "2026-01-06",
      "body"
    );
    expect(url).toBe("https://github.test/issues/7");
    expect(github.finds).toEqual(["Strictly morning report 2026-01-06"]);
    ledger.close();
  });

  it("keeps the report file when posting fails", async () => {
    const github = fakeGitHub();
    github.findOrCreateIssue = async () => {
      throw new Error("network down");
    };
    const ledger = Ledger.open(path.join(dir, "ledger.db"));
    const notes: string[] = [];
    const result = await morningReport({
      night,
      stateDir,
      runDir,
      promotions,
      poster: { github, ledger },
      log: (t) => notes.push(t),
    });
    expect(result).not.toHaveProperty("url");
    expect(result.problem).toBe("the report could not be posted: network down");
    expect(fs.existsSync(result.file)).toBe(true);
    expect(notes).toContain("the report could not be posted: network down");
    ledger.close();
  });
});
