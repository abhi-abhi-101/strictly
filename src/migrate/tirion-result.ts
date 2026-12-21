import { z } from "zod";

export type TirionArgsInput = {
  model: string;
  maxRequests: number;
  timeoutSec: number;
  resultFile: string;
  resumeSessionId?: string;
};

export function tirionArgs(input: TirionArgsInput): string[] {
  const args = [
    "--prompt",
    "-",
    "--mode",
    "build",
    "--access",
    "workspace",
    "--prompt-permission-mode",
    "fail-on-ask",
    "--shell-sandbox",
    "required",
    "--allow-tool",
    "read_slice",
    "--allow-tool",
    "apply_patch",
    "--allow-tool",
    "grep",
    "--allow-tool",
    "glob",
    "--allow-tool",
    "list_dir",
    "--no-memory-auto-save",
    "--no-subagents",
    "--build-provider-profile",
    "google",
    "--build-base-model",
    input.model,
    "--max-model-requests",
    String(input.maxRequests),
    "--timeout",
    String(input.timeoutSec),
    "--format",
    "result-json",
    "--result-file",
    input.resultFile,
  ];

  if (input.resumeSessionId && input.resumeSessionId.length > 0) {
    args.push("--resume", input.resumeSessionId);
  }

  return args;
}

export function tirionEnv(settingsPath: string): Record<string, string> {
  return {
    TIRION_SETTINGS_PATH: settingsPath,
    TIRION_DISABLE_TELEMETRY: "1",
    TIRION_DISABLE_TRACE_UPLOADS: "1",
  };
}

const ResultSchema = z.object({
  session_id: z.string().optional(),
  outcome: z
    .object({
      status: z.string(),
      reason: z.string().optional(),
    })
    .optional(),
  exit_code: z.number().optional(),
  exit_classification: z.string().optional(),
  incomplete: z
    .object({
      reason: z.string().optional(),
    })
    .optional(),
  final_text: z.string().optional(),
  error: z.string().optional(),
  tools: z
    .object({
      calls: z.number().optional(),
      successes: z.number().optional(),
      errors: z.number().optional(),
      denials: z.number().optional(),
    })
    .optional(),
  usage: z
    .object({
      turn: z
        .object({
          provider_request_attempts: z.number().nullable().optional(),
          input_tokens: z.number().nullable().optional(),
          cached_input_tokens: z.number().nullable().optional(),
          output_tokens: z.number().nullable().optional(),
        })
        .optional(),
    })
    .optional(),
  effective_model: z.string().optional(),
  configured_model: z.string().optional(),
  sandbox_degraded: z.boolean().optional(),
  approval_bypass: z.boolean().optional(),
});

export type TirionResultFile = z.infer<typeof ResultSchema>;

export function parseResultFile(text: string): TirionResultFile | undefined {
  try {
    const parsed = JSON.parse(text);
    const result = ResultSchema.safeParse(parsed);
    if (result.success) {
      return result.data;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function sessionIdFrom(text: string): string | undefined {
  const match = text.match(/tirion: session (sess_[A-Za-z0-9]+)/);
  if (match && match[1]) {
    return match[1];
  }
  return undefined;
}

export type TirionKind =
  | "ok"
  | "step_limit"
  | "asked_permission"
  | "rate_limited"
  | "config_error"
  | "provider_busy"
  | "timed_out"
  | "provider_error"
  | "refused"
  | "failed";

export type ClassifyInput = {
  exitCode: number;
  timedOut: boolean;
  result: TirionResultFile | undefined;
};

export function classifyRun(input: ClassifyInput): { kind: TirionKind; daily: boolean } {
  const error = input.result?.error ?? "";
  const errorLower = error.toLowerCase();
  const daily =
    errorLower.includes("per day") || errorLower.includes("perday");

  if (!input.result) {
    if (input.timedOut || input.exitCode === 143) {
      return { kind: "timed_out", daily: false };
    }
    return { kind: "failed", daily: false };
  }

  if (input.exitCode === 0 && input.result.outcome?.status === "completed") {
    return { kind: "ok", daily: false };
  }

  if (
    input.result.exit_classification === "permission_fail" ||
    input.result.incomplete?.reason === "fail_on_ask"
  ) {
    return { kind: "asked_permission", daily: false };
  }

  if (input.result.outcome?.status === "incomplete") {
    return { kind: "step_limit", daily: false };
  }

  if (error.includes("RESOURCE_EXHAUSTED") || error.includes("429")) {
    return { kind: "rate_limited", daily };
  }

  if (
    error.includes("API key not valid") ||
    error.includes("INVALID_ARGUMENT") ||
    error.includes("NOT_FOUND")
  ) {
    return { kind: "config_error", daily: false };
  }

  if (
    input.exitCode === 143 &&
    error.includes("while the provider was being retried")
  ) {
    return { kind: "provider_busy", daily: false };
  }

  if (input.exitCode === 143 || input.timedOut) {
    return { kind: "timed_out", daily: false };
  }

  if (input.exitCode === 75) {
    return { kind: "provider_error", daily: false };
  }

  if (error.includes("the model refused this request")) {
    return { kind: "refused", daily: false };
  }

  return { kind: "failed", daily: false };
}

export type TurnFacts = {
  sessionId: string | undefined;
  finalText: string;
  error: string | undefined;
  requests: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  toolCalls: number;
  denials: number;
  sandboxDegraded: boolean;
  approvalBypass: boolean;
  model: string | undefined;
};

export function turnFacts(result: TirionResultFile | undefined, stderr: string): TurnFacts {
  const sessionId = result?.session_id ?? sessionIdFrom(stderr);
  const finalText = result?.final_text ?? "";
  const error = result?.error;
  const turnUsage = result?.usage?.turn;
  const requests = turnUsage?.provider_request_attempts ?? 0;
  const inputTokens = turnUsage?.input_tokens ?? 0;
  const cachedTokens = turnUsage?.cached_input_tokens ?? 0;
  const outputTokens = turnUsage?.output_tokens ?? 0;
  const toolCalls = result?.tools?.calls ?? 0;
  const denials = result?.tools?.denials ?? 0;
  const sandboxDegraded = result?.sandbox_degraded ?? false;
  const approvalBypass = result?.approval_bypass ?? false;
  const model = result?.effective_model ?? result?.configured_model;

  return {
    sessionId,
    finalText,
    error,
    requests,
    inputTokens,
    cachedTokens,
    outputTokens,
    toolCalls,
    denials,
    sandboxDegraded,
    approvalBypass,
    model,
  };
}
