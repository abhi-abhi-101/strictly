import { describe, it, expect } from "vitest";
import { summarize, waitForChecks, conditionText, sonarGate, gateLine } from "../../src/gate/checks.js";
import type { GitHubClient, CheckRun } from "../../src/github/client.js";
import type { SonarClient, GateCondition, SonarIssue } from "../../src/sonar/client.js";

function run(name: string, status: string, conclusion: string | null): CheckRun {
  return { name, status, conclusion, head_sha: "a".repeat(40) };
}

const required = ["build-test", "strictly-proof"];
const failedCoverage: GateCondition = {
  status: "ERROR",
  metricKey: "new_coverage",
  comparator: "LT",
  errorThreshold: "80",
  actualValue: "61.0"
};

describe("required checks", () => {
  it("passes when every required check succeeded", () => {
    const runs = [run("build-test", "completed", "success"), run("strictly-proof", "completed", "success")];
    expect(summarize(runs, required)).toEqual({
      status: "passed",
      checks: [{ name: "build-test", conclusion: "success" }, { name: "strictly-proof", conclusion: "success" }],
      missing: []
    });
  });

  it("fails as soon as one required check failed and names the ones still running", () => {
    const runs = [run("build-test", "completed", "failure"), run("strictly-proof", "in_progress", null)];
    expect(summarize(runs, required)).toEqual({
      status: "failed",
      checks: [{ name: "build-test", conclusion: "failure" }],
      missing: ["strictly-proof"]
    });
  });

  it("keeps waiting while a required check runs and ignores checks that are not required", () => {
    const runs = [run("build-test", "completed", "success"), run("lint", "completed", "failure")];
    expect(summarize(runs, required)).toBeUndefined();
  });

  it("polls until the required checks finish", async () => {
    let callCount = 0;
    const slept: number[] = [];
    const github: Pick<GitHubClient, "listCheckRuns"> = {
      listCheckRuns: async () => {
        callCount++;
        if (callCount === 1) return [run("build-test", "in_progress", null)];
        if (callCount === 2) return [run("build-test", "completed", "success"), run("strictly-proof", "queued", null)];
        return [run("build-test", "completed", "success"), run("strictly-proof", "completed", "success")];
      }
    };
    const sleep = async (ms: number): Promise<void> => { slept.push(ms); };
    const result = await waitForChecks(github, "sha", required, { timeoutMs: 60000, pollMs: 5000, sleep });
    expect(result.status).toEqual("passed");
    expect(callCount).toEqual(3);
    expect(slept).toEqual([5000, 5000]);
  });

  it("stops waiting after the timeout and names the missing checks", async () => {
    let nowCounter = 0;
    const github: Pick<GitHubClient, "listCheckRuns"> = { listCheckRuns: async () => [run("lint", "completed", "success")] };
    const result = await waitForChecks(github, "sha", required, {
      timeoutMs: 2500,
      pollMs: 1000,
      sleep: (): Promise<void> => Promise.resolve(),
      now: () => {
        const res = nowCounter;
        nowCounter += 1000;
        return res;
      }
    });
    expect(result).toEqual({ status: "timed_out", checks: [], missing: ["build-test", "strictly-proof"] });
  });

  it("waits with a real timer when no sleep is given", async () => {
    let callCount = 0;
    const github: Pick<GitHubClient, "listCheckRuns"> = {
      listCheckRuns: async () => {
        callCount++;
        if (callCount === 1) return [];
        return [run("build-test", "completed", "success"), run("strictly-proof", "completed", "success")];
      }
    };
    const result = await waitForChecks(github, "sha", required, { timeoutMs: 60000, pollMs: 1 });
    expect(result.status).toEqual("passed");
  });
});

describe("SonarQube gate", () => {
  it("describes a failed condition by its value and threshold", () => {
    expect(conditionText(failedCoverage)).toEqual("new_coverage 61.0 < 80");
    expect(conditionText({ status: "ERROR", metricKey: "new_coverage", errorThreshold: "80" })).toEqual("new_coverage ? vs 80");
  });

  it("lists the failed conditions and the open issues of the pull request", async () => {
    const inputs: unknown[] = [];
    const issue: SonarIssue = {
      key: "k1",
      rule: "typescript:S1481",
      component: "p:src/a.ts",
      line: 3,
      message: "Remove this unused variable."
    };
    const sonar: Pick<SonarClient, "projectStatus" | "searchIssues"> = {
      projectStatus: async (input) => {
        inputs.push(input);
        return { status: "ERROR", conditions: [failedCoverage, { status: "OK", metricKey: "new_bugs" }] };
      },
      searchIssues: async () => [issue]
    };
    const result = await sonarGate(sonar, "p", 12);
    expect(result).toEqual({ status: "ERROR", failed: ["new_coverage 61.0 < 80"], issues: [issue] });
    expect(inputs).toEqual([{ projectKey: "p", pullRequest: "12" }]);
  });

  it("still reports the gate when the issue search fails", async () => {
    const sonar: Pick<SonarClient, "projectStatus" | "searchIssues"> = {
      projectStatus: async () => ({ status: "OK", conditions: [] }),
      searchIssues: async () => { throw new Error("search failed"); }
    };
    const result = await sonarGate(sonar, "p", 12);
    expect(result).toEqual({ status: "OK", failed: [], issues: [] });
  });

  it("prints one line for the gate", () => {
    expect(gateLine({ status: "OK", failed: [], issues: [] })).toEqual("quality gate: PASSED");
    expect(gateLine({ status: "ERROR", failed: ["a", "b"], issues: [] })).toEqual("quality gate: FAILED (a; b)");
    expect(gateLine({ status: "UNKNOWN", failed: [], issues: [] })).toEqual("quality gate: UNKNOWN");
  });
});
