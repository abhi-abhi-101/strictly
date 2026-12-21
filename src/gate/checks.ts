import type { GitHubClient, CheckRun } from "../github/client.js";
import type { SonarClient, GateCondition, GateStatus, SonarIssue } from "../sonar/client.js";

export type CheckResult = { name: string; conclusion: string };
export type ChecksOutcome = { status: "passed" | "failed" | "timed_out"; checks: CheckResult[]; missing: string[] };
export type WaitOptions = { timeoutMs: number; pollMs: number; sleep?: (ms: number) => Promise<void>; now?: () => number };

function progress(runs: readonly CheckRun[], required: readonly string[]): { checks: CheckResult[]; missing: string[] } {
  const checks: CheckResult[] = [];
  const missing: string[] = [];
  for (const name of required) {
    const run = runs.find((r) => r.name === name && r.status === "completed");
    if (run) {
      checks.push({ name, conclusion: run.conclusion ?? "unknown" });
    } else {
      missing.push(name);
    }
  }
  return { checks, missing };
}

export function summarize(runs: readonly CheckRun[], required: readonly string[]): ChecksOutcome | undefined {
  const { checks, missing } = progress(runs, required);
  if (checks.some((c) => c.conclusion !== "success")) {
    return { status: "failed", checks, missing };
  }
  if (missing.length === 0) {
    return { status: "passed", checks, missing };
  }
  return undefined;
}

export async function waitForChecks(
  github: Pick<GitHubClient, "listCheckRuns">,
  sha: string,
  required: readonly string[],
  options: WaitOptions
): Promise<ChecksOutcome> {
  const sleep = options.sleep ?? ((ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms)));
  const now = options.now ?? ((): number => Date.now());
  const start = now();
  while (true) {
    const runs = await github.listCheckRuns(sha);
    const outcome = summarize(runs, required);
    if (outcome) {
      return outcome;
    }
    if (now() - start >= options.timeoutMs) {
      return { status: "timed_out", ...progress(runs, required) };
    }
    await sleep(options.pollMs);
  }
}

export type SonarOutcome = { status: GateStatus; failed: string[]; issues: SonarIssue[] };

function comparatorText(comparator: string | undefined): string {
  switch (comparator) {
    case "LT": return "<";
    case "GT": return ">";
    case "EQ": return "=";
    case "NE": return "!=";
    default: return "vs";
  }
}

export function conditionText(c: GateCondition): string {
  return c.metricKey + " " + (c.actualValue ?? "?") + " " + comparatorText(c.comparator) + " " + (c.errorThreshold ?? "?");
}

export async function sonarGate(
  sonar: Pick<SonarClient, "projectStatus" | "searchIssues">,
  projectKey: string,
  prNumber: number
): Promise<SonarOutcome> {
  const gate = await sonar.projectStatus({ projectKey, pullRequest: String(prNumber) });
  const failed = gate.conditions.filter((c) => c.status === "ERROR").map(conditionText);
  const issues = await sonar.searchIssues({
    componentKeys: projectKey,
    pullRequest: String(prNumber),
    resolved: false
  }).catch((): SonarIssue[] => []);
  return { status: gate.status, failed, issues };
}

export function gateLine(outcome: SonarOutcome): string {
  if (outcome.status === "OK") {
    return "quality gate: PASSED";
  }
  if (outcome.status === "ERROR") {
    return "quality gate: FAILED (" + outcome.failed.join("; ") + ")";
  }
  return "quality gate: " + outcome.status;
}
