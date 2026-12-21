import * as fs from "node:fs";
import * as path from "node:path";
import {
  createShellSubagentProfile,
  LocalSandbox,
  CommandSubagentRunner,
} from "@future-agi/omega-core";
import {
  tirionArgs,
  tirionEnv,
  parseResultFile,
  sessionIdFrom,
  classifyRun,
  turnFacts,
  type TirionKind,
  type TurnFacts,
} from "./tirion-result.js";

export type RunTirionInput = {
  worktree: string;
  brief: string;
  model: string;
  maxRequests: number;
  timeoutSec: number;
  settingsPath: string;
  resultFile: string;
  resumeSessionId?: string;
  command?: string;
  commandArgs?: readonly string[];
  graceSec?: number;
  onSessionId?: (id: string) => void;
};

export type TirionTurn = TurnFacts & {
  kind: TirionKind;
  daily: boolean;
  exitCode: number;
  timedOut: boolean;
  durationMs: number;
};

export async function runTirion(input: RunTirionInput): Promise<TirionTurn> {
  const {
    worktree,
    brief,
    model,
    maxRequests,
    timeoutSec,
    settingsPath,
    resultFile,
    resumeSessionId,
    command,
    commandArgs,
    graceSec,
    onSessionId,
  } = input;

  fs.mkdirSync(path.dirname(resultFile), { recursive: true });
  fs.rmSync(resultFile, { force: true });

  const limitMs = (timeoutSec + (graceSec ?? 60)) * 1000;
  const args = [
    ...(commandArgs ?? []),
    ...tirionArgs({
      model,
      maxRequests,
      timeoutSec,
      resultFile,
      resumeSessionId,
    }),
  ];

  const profile = createShellSubagentProfile({
    id: "tirion",
    name: "Tirion",
    command: command ?? "tirion",
    args,
    cwd: worktree,
    timeoutMs: limitMs,
    description: "Tirion headless turn with file tools only",
  });

  const sandbox = new LocalSandbox({
    mode: "local",
    root: worktree,
    inheritEnv: false,
    timeoutMs: limitMs,
  });

  const runner = new CommandSubagentRunner({
    defaultTimeoutMs: limitMs,
  });

  let stderrSoFar = "";
  let reported = false;

  const onStderrChunk = (chunk: string): void => {
    stderrSoFar += chunk;
    if (!reported) {
      const id = sessionIdFrom(stderrSoFar);
      if (id !== undefined) {
        reported = true;
        onSessionId?.(id);
      }
    }
  };

  const run = await runner.run({
    task: "Tirion turn in " + worktree,
    profile,
    sandbox,
    stdin: brief,
    timeoutMs: limitMs,
    env: tirionEnv(settingsPath),
    onStderrChunk,
  });

  const file = fs.existsSync(resultFile)
    ? parseResultFile(fs.readFileSync(resultFile, "utf8"))
    : undefined;

  const { kind, daily } = classifyRun({
    exitCode: run.exitCode,
    timedOut: run.timedOut,
    result: file,
  });

  const facts = turnFacts(file, run.stderr);
  if (!reported && facts.sessionId !== undefined) {
    reported = true;
    onSessionId?.(facts.sessionId);
  }

  return {
    ...facts,
    kind,
    daily,
    exitCode: run.exitCode,
    timedOut: run.timedOut,
    durationMs: run.durationMs,
  };
}
