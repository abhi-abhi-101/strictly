import { describe, it, expect } from "vitest";
import {
  tirionArgs,
  tirionEnv,
  parseResultFile,
  sessionIdFrom,
  classifyRun,
  turnFacts,
  type TirionResultFile,
  type TirionKind,
} from "../../src/migrate/tirion-result.js";

function r(extra?: Partial<TirionResultFile>): TirionResultFile {
  return {
    session_id: "sess_abc123",
    outcome: { status: "completed" },
    exit_code: 0,
    exit_classification: "success",
    ...extra,
  };
}

describe("tirion-result", () => {
  it("builds the Tirion command line without risky flags", () => {
    const args = tirionArgs({
      model: "gemini-3.5-flash-lite",
      maxRequests: 15,
      timeoutSec: 840,
      resultFile: "/s/r.json",
    });
    expect(args.length).toBe(34);
    const permIndex = args.indexOf("--prompt-permission-mode");
    expect(args[permIndex + 1]).toBe("fail-on-ask");
    const modelIndex = args.indexOf("--build-base-model");
    expect(args[modelIndex + 1]).toBe("gemini-3.5-flash-lite");
    const reqIndex = args.indexOf("--max-model-requests");
    expect(args[reqIndex + 1]).toBe("15");
    expect(args).not.toContain("--resume");

    expect(args).not.toContain("auto-approve-ask");
    expect(args).not.toContain("--allow-network");
    const allowToolIndices = args
      .map((val, idx) => (val === "--allow-tool" ? idx : -1))
      .filter((idx) => idx !== -1);
    for (const idx of allowToolIndices) {
      expect(args[idx + 1]).not.toBe("shell");
    }
  });

  it("adds the resume flag only for a session id", () => {
    const argsWithResume = tirionArgs({
      model: "gemini-3.5-flash-lite",
      maxRequests: 15,
      timeoutSec: 840,
      resultFile: "/s/r.json",
      resumeSessionId: "sess_x",
    });
    expect(argsWithResume.slice(-2)).toEqual(["--resume", "sess_x"]);
  });

  it("sets the settings path and turns telemetry off", () => {
    const env = tirionEnv("/s/t.toml");
    expect(env).toEqual({
      TIRION_SETTINGS_PATH: "/s/t.toml",
      TIRION_DISABLE_TELEMETRY: "1",
      TIRION_DISABLE_TRACE_UPLOADS: "1",
    });
  });

  it("reads a result file and rejects anything else", () => {
    const parsed = parseResultFile(
      JSON.stringify(r({ tools: { calls: 3, denials: 1 } }))
    );
    expect(parsed?.session_id).toBe("sess_abc123");
    expect(parsed?.tools?.denials).toBe(1);

    expect(parseResultFile("not json")).toBeUndefined();
    expect(parseResultFile("[1]")).toBeUndefined();
  });

  it("finds the session id in stderr", () => {
    expect(sessionIdFrom("tirion: session sess_9f8e7d\nmore")).toBe(
      "sess_9f8e7d"
    );
    expect(sessionIdFrom("nothing")).toBeUndefined();
  });

  const classifyCases: Array<{
    name: string;
    exitCode: number;
    timedOut: boolean;
    result: TirionResultFile | undefined;
    kind: TirionKind;
    daily: boolean;
  }> = [
    {
      name: "a completed run",
      exitCode: 0,
      timedOut: false,
      result: r(),
      kind: "ok",
      daily: false,
    },
    {
      name: "a permission ask",
      exitCode: 1,
      timedOut: false,
      result: r({
        outcome: { status: "failed" },
        exit_classification: "permission_fail",
        incomplete: { reason: "fail_on_ask" },
      }),
      kind: "asked_permission",
      daily: false,
    },
    {
      name: "a used-up request budget",
      exitCode: 1,
      timedOut: false,
      result: r({
        outcome: { status: "incomplete", reason: "step_limit" },
        exit_classification: "incomplete",
        incomplete: { reason: "step_limit" },
      }),
      kind: "step_limit",
      daily: false,
    },
    {
      name: "a per-minute limit",
      exitCode: 1,
      timedOut: false,
      result: r({
        outcome: { status: "failed" },
        error:
          "provider request failed: Google rejected request (RESOURCE_EXHAUSTED): Generate content input tokens per minute limit exceeded",
      }),
      kind: "rate_limited",
      daily: false,
    },
    {
      name: "a per-day limit",
      exitCode: 1,
      timedOut: false,
      result: r({
        outcome: { status: "failed" },
        error:
          "provider request failed: Google rejected request (RESOURCE_EXHAUSTED): requests per day limit exceeded",
      }),
      kind: "rate_limited",
      daily: true,
    },
    {
      name: "a bad key",
      exitCode: 1,
      timedOut: false,
      result: r({
        outcome: { status: "failed" },
        error: "Google rejected request (INVALID_ARGUMENT): API key not valid",
      }),
      kind: "config_error",
      daily: false,
    },
    {
      name: "a busy provider",
      exitCode: 143,
      timedOut: false,
      result: r({
        outcome: { status: "failed" },
        error: "timed out while the provider was being retried",
      }),
      kind: "provider_busy",
      daily: false,
    },
    {
      name: "a timeout",
      exitCode: 143,
      timedOut: false,
      result: r({
        outcome: { status: "failed" },
        error: "timed out",
      }),
      kind: "timed_out",
      daily: false,
    },
    {
      name: "a lost connection",
      exitCode: 75,
      timedOut: false,
      result: r({
        outcome: { status: "failed" },
      }),
      kind: "provider_error",
      daily: false,
    },
    {
      name: "a refusal",
      exitCode: 1,
      timedOut: false,
      result: r({
        outcome: { status: "failed" },
        error: "the model refused this request: the provider stopped the answer",
      }),
      kind: "refused",
      daily: false,
    },
    {
      name: "another failure",
      exitCode: 1,
      timedOut: false,
      result: r({
        outcome: { status: "failed" },
        error: "something else",
      }),
      kind: "failed",
      daily: false,
    },
    {
      name: "a missing result after a timeout",
      exitCode: 1,
      timedOut: true,
      result: undefined,
      kind: "timed_out",
      daily: false,
    },
    {
      name: "a missing result",
      exitCode: 1,
      timedOut: false,
      result: undefined,
      kind: "failed",
      daily: false,
    },
  ];

  it.each(classifyCases)(
    "classifies $name",
    ({ exitCode, timedOut, result, kind, daily }) => {
      expect(classifyRun({ exitCode, timedOut, result })).toEqual({
        kind,
        daily,
      });
    }
  );

  it("collects the turn's numbers, with missing values as zero", () => {
    const facts = turnFacts(
      parseResultFile(
        JSON.stringify(
          r({
            final_text: "done",
            usage: {
              turn: {
                provider_request_attempts: 7,
                input_tokens: 1000,
                cached_input_tokens: null,
                output_tokens: 50,
              },
            },
            tools: { calls: 4, denials: 1 },
            effective_model: "gemini-3.5-flash-lite",
            sandbox_degraded: false,
          })
        )
      ),
      ""
    );
    expect(facts).toEqual({
      sessionId: "sess_abc123",
      finalText: "done",
      error: undefined,
      requests: 7,
      inputTokens: 1000,
      cachedTokens: 0,
      outputTokens: 50,
      toolCalls: 4,
      denials: 1,
      sandboxDegraded: false,
      approvalBypass: false,
      model: "gemini-3.5-flash-lite",
    });

    const fallbackFacts = turnFacts(undefined, "tirion: session sess_zz9\n");
    expect(fallbackFacts.sessionId).toBe("sess_zz9");
    expect(fallbackFacts.requests).toBe(0);
    expect(fallbackFacts.finalText).toBe("");
  });
});
