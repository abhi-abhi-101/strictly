import * as fs from "node:fs";
import * as path from "node:path";
import { runTirion, type RunTirionInput } from "../migrate/tirion.js";
import type { NightFacts } from "./facts.js";
import { templateNarrative, validateNumbers, type Narrative } from "./morning-report.js";

export type ReporterSetup = {
  workDir: string;
  settingsPath: string;
  model: string;
  maxRequests: number;
  timeoutSec: number;
  command?: string;
  commandArgs?: readonly string[];
};

export type ReporterResult = {
  narrative: Narrative;
  attempts: number;
  requests: number;
  sessions: string[];
  problem?: string;
};

export const MAX_PARAGRAPH = 1200;

export function reporterTask(facts: NightFacts, unknownNumbers: readonly string[]): string {
  const lines = [
    "You are the Reporter of an overnight crew that makes a TypeScript codebase stricter. " +
      "Write the one paragraph that goes under the headline of this morning's report, for the people who own the code.",
    "",
    "Rules:",
    "- Use only numbers that appear in the facts below, written as digits. Do not add, round or work out new numbers.",
    "- Do not mention dates, clock times, file paths or pull request links: the lists below the paragraph show those.",
    "- Plain words, a little warm, no hype, no emoji. At most 120 words, one paragraph, no headings or lists.",
    "- Be honest about what went wrong.",
    "- Do not use any tool and do not change any file. Reply with the paragraph and nothing else.",
  ];
  if (unknownNumbers.length > 0) {
    lines.push(
      "",
      "Your last paragraph used numbers that are not in the facts: " +
        unknownNumbers.join(", ") +
        ". Write it again without them."
    );
  }
  lines.push("", "Facts:", JSON.stringify(facts, null, 2));
  return lines.join("\n");
}

export function cleanReply(text: string): string {
  const lines = text.trim().split("\n");
  if (lines[0].startsWith("```")) {
    lines.shift();
  }
  if (lines.length > 0 && lines[lines.length - 1].trim() === "```") {
    lines.pop();
  }
  return lines.join(" ").replace(/\s+/g, " ").trim();
}

export async function writeNarrative(facts: NightFacts, setup: ReporterSetup): Promise<ReporterResult> {
  fs.mkdirSync(setup.workDir, { recursive: true });
  const sessions: string[] = [];
  let requests = 0;
  let unknown: string[] = [];
  let problem: string | undefined;
  let attempts = 0;

  while (attempts < 2) {
    attempts += 1;
    const input: RunTirionInput = {
      worktree: setup.workDir,
      brief: reporterTask(facts, unknown),
      model: setup.model,
      maxRequests: setup.maxRequests,
      timeoutSec: setup.timeoutSec,
      settingsPath: setup.settingsPath,
      resultFile: path.join(setup.workDir, "result-" + attempts + ".json"),
      graceSec: 30,
      ...(setup.command === undefined ? {} : { command: setup.command }),
      ...(setup.commandArgs === undefined ? {} : { commandArgs: setup.commandArgs }),
    };

    const turn = await runTirion(input);
    requests += turn.requests;
    if (turn.sessionId !== undefined) {
      sessions.push(turn.sessionId);
    }

    const text = cleanReply(turn.finalText);

    if (turn.kind !== "ok" || text === "") {
      problem = "the Reporter agent stopped: " + turn.kind;
      break;
    }

    if (text.length > MAX_PARAGRAPH) {
      problem = "the paragraph was longer than " + MAX_PARAGRAPH + " characters";
      unknown = [];
      continue;
    }

    unknown = validateNumbers(text, facts);
    if (unknown.length === 0) {
      return { narrative: { text, source: "reporter" }, attempts, requests, sessions };
    }
    problem = "numbers that are not in the facts: " + unknown.join(", ");
  }

  return { narrative: { text: templateNarrative(facts), source: "template" }, attempts, requests, sessions, problem };
}
