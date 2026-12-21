import * as fs from "node:fs";
import * as path from "node:path";

function findArg(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index !== -1 && index + 1 < args.length) {
    return args[index + 1];
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function applyScriptTurn(scriptPath: string): { scenario: string | undefined; reply: string | undefined } {
  const resolvedScriptPath = path.resolve(scriptPath);
  const countPath = resolvedScriptPath + ".count";
  let count = 0;
  if (fs.existsSync(countPath)) {
    const content = fs.readFileSync(countPath, "utf8").trim();
    const parsedCount = Number(content);
    if (Number.isInteger(parsedCount)) {
      count = parsedCount;
    }
  }

  const rawScript = fs.readFileSync(resolvedScriptPath, "utf8");
  const parsedScript: unknown = JSON.parse(rawScript);
  if (!isRecord(parsedScript)) {
    throw new Error("Invalid script JSON");
  }

  const turnsProp = parsedScript.turns;
  if (!Array.isArray(turnsProp)) {
    throw new Error("Script turns must be an array");
  }

  const turnIndex = Math.min(count, turnsProp.length - 1);
  const turn = turnsProp[turnIndex];
  if (!isRecord(turn)) {
    throw new Error("Invalid script turn");
  }

  let scenario: string | undefined;
  if (typeof turn.scenario === "string") {
    scenario = turn.scenario;
  }
  const reply = typeof turn.reply === "string" ? turn.reply : undefined;

  if ("writes" in turn) {
    const writesProp = turn.writes;
    if (isRecord(writesProp)) {
      for (const [filePath, fileContent] of Object.entries(writesProp)) {
        if (typeof fileContent === "string") {
          const targetPath = path.resolve(process.cwd(), filePath);
          fs.mkdirSync(path.dirname(targetPath), { recursive: true });
          fs.writeFileSync(targetPath, fileContent, "utf8");
        }
      }
    }
  }

  fs.writeFileSync(countPath, String(count + 1), "utf8");
  return { scenario, reply };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const resultFile = findArg(args, "--result-file");
  const resume = findArg(args, "--resume");
  const model = findArg(args, "--build-base-model");
  const fakeScript = findArg(args, "--fake-script");

  let scenario = "ok";
  let reply: string | undefined;
  const edits: string[] = [];

  if (fakeScript) {
    const applied = applyScriptTurn(fakeScript);
    if (applied.scenario !== undefined) {
      scenario = applied.scenario;
    }
    reply = applied.reply;
  }

  let stdinData = "";
  for await (const chunk of process.stdin) {
    stdinData += chunk;
  }

  const lines = stdinData.split("\n");
  for (const line of lines) {
    if (!fakeScript && line.startsWith("FAKE ")) {
      scenario = line.slice(5).trim();
    } else if (line.startsWith("EDIT ")) {
      edits.push(line.slice(5).trim());
    }
  }

  const sessionId = resume !== undefined && resume !== "" ? resume : "sess_fake0001";
  process.stderr.write("tirion: session " + sessionId + "\n");

  if (scenario === "hang") {
    await new Promise((resolve) => setTimeout(resolve, 30000));
    process.exit(0);
  }

  for (const edit of edits) {
    const targetPath = path.resolve(process.cwd(), edit);
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.appendFileSync(targetPath, "// fake edit\n", "utf8");
  }

  let status: "completed" | "incomplete" | "failed" = "completed";
  let exitCode = 0;
  let exitClassification = "success";
  let finalText = "Edited.\n{\"changed\": true, \"summary\": \"fake edit\", \"runtimeChange\": null}";
  let denials = 0;
  let incomplete: { reason: string } | undefined = undefined;
  let error: string | undefined = undefined;

  if (scenario === "ok") {
    status = "completed";
    exitCode = 0;
    exitClassification = "success";
    denials = 0;
  } else if (scenario === "denial") {
    status = "completed";
    exitCode = 0;
    exitClassification = "success";
    denials = 1;
  } else if (scenario === "steplimit") {
    status = "incomplete";
    exitCode = 1;
    exitClassification = "incomplete";
    incomplete = { reason: "step_limit" };
    finalText = "Still reading.";
    denials = 0;
  } else if (scenario === "ask") {
    status = "failed";
    exitCode = 1;
    exitClassification = "permission_fail";
    incomplete = { reason: "fail_on_ask" };
    error = "non-interactive prompt requested permission";
    finalText = "";
    denials = 0;
  } else if (scenario === "key") {
    status = "failed";
    exitCode = 1;
    exitClassification = "failure";
    error = "provider request failed: Google rejected request (INVALID_ARGUMENT): API key not valid";
    finalText = "";
    denials = 0;
  } else if (scenario === "ratelimit") {
    status = "failed";
    exitCode = 1;
    exitClassification = "failure";
    error = "provider request failed: Google rejected request (RESOURCE_EXHAUSTED): requests per day limit exceeded";
    finalText = "";
    denials = 0;
  } else if (scenario === "minutelimit") {
    status = "failed";
    exitCode = 1;
    exitClassification = "failure";
    error =
      "provider request failed: Google rejected request (RESOURCE_EXHAUSTED): " +
      "Generate content input tokens per minute limit exceeded. Please retry in 59s.";
    finalText = "";
    denials = 0;
  } else if (scenario === "busy") {
    status = "failed";
    exitCode = 143;
    exitClassification = "failure";
    error = "the run timed out while the provider was being retried";
    finalText = "";
    denials = 0;
  } else if (scenario === "exit75") {
    status = "failed";
    exitCode = 75;
    exitClassification = "failure";
    error = "provider connection lost";
    finalText = "";
    denials = 0;
  }

  if (reply !== undefined) {
    finalText = reply;
  }

  if (resultFile) {
    const resultObj: Record<string, unknown> = {
      schema_version: 1,
      session_id: sessionId,
      outcome: { status, ...(incomplete ? { incomplete } : {}) },
      exit_code: exitCode,
      exit_classification: exitClassification,
      final_text: finalText,
      tools: {
        calls: 2,
        successes: 2,
        errors: 0,
        denials,
      },
      usage: {
        turn: {
          provider_request_attempts: 3,
          input_tokens: 1200,
          cached_input_tokens: 800,
          output_tokens: 40,
        },
      },
      effective_model: model ?? "gemini-test",
      sandbox_degraded: false,
      approval_bypass: false,
      fake_args: args,
      fake_settings: process.env.TIRION_SETTINGS_PATH ?? null,
      fake_leak: process.env.STRICTLY_FAKE_SECRET ?? null,
    };

    if (error !== undefined) {
      resultObj.error = error;
    }

    fs.mkdirSync(path.dirname(resultFile), { recursive: true });
    fs.writeFileSync(resultFile, JSON.stringify(resultObj, null, 2), "utf8");
  }

  process.exit(exitCode);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
