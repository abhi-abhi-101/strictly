import * as path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadConfig, secretValues } from "../config.js";
import { nightId } from "../util/time.js";
import { Redactor } from "../util/redact.js";
import { RunLog } from "../log/runlog.js";
import { supervise, type Child, type ChildExit } from "../crew/supervisor.js";
import type { Io } from "./io.js";

export const BACKOFF_MS: readonly number[] = [5000, 15000, 30000, 60000, 120000];
export const MAX_RESTARTS = 5;

const USAGE = "Usage: strictly night [--config <file>] [--max-items <n>]";

export type NightCommandDeps = {
  spawnShift: (args: string[]) => Child;
  env: NodeJS.ProcessEnv;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  onSignal: (handler: (signal: NodeJS.Signals) => void) => void;
};

function spawnShift(args: string[]): Child {
  const cli = fileURLToPath(new URL("../cli.js", import.meta.url));
  const child = spawn(process.execPath, [cli, "shift", ...args], { stdio: "inherit" });
  const exited = new Promise<ChildExit>((resolve) => {
    child.on("exit", (code, signal) => resolve({ code, signal }));
    child.on("error", () => resolve({ code: 1, signal: null }));
  });
  return {
    exited,
    kill: (signal) => {
      child.kill(signal);
    },
  };
}

function onSignal(handler: (signal: NodeJS.Signals) => void): void {
  process.once("SIGINT", () => handler("SIGINT"));
  process.once("SIGTERM", () => handler("SIGTERM"));
}

const DEFAULT_DEPS: NightCommandDeps = {
  spawnShift,
  env: process.env,
  now: () => new Date(),
  sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
  onSignal,
};

export async function nightCommand(
  args: string[],
  io: Io,
  deps: NightCommandDeps = DEFAULT_DEPS,
): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      options: { config: { type: "string" }, "max-items": { type: "string" } },
      strict: true,
      allowPositionals: false,
    });
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    io.stderr.write(message + "\n" + USAGE + "\n");
    return 2;
  }
  const config = parsed.values.config;
  const maxItems = parsed.values["max-items"];
  if (maxItems !== undefined && !/^[1-9][0-9]{0,2}$/.test(maxItems)) {
    io.stderr.write(USAGE + "\n");
    return 2;
  }
  const shiftArgs: string[] = [];
  if (config !== undefined) {
    shiftArgs.push("--config", config);
  }
  if (maxItems !== undefined) {
    shiftArgs.push("--max-items", maxItems);
  }

  try {
    const configPath = path.resolve(config ?? "strictly.config.json");
    loadConfig({ path: configPath });
    const night = nightId(deps.now());
    const runDir = path.join(path.dirname(configPath), "runs", night);
    const redactor = new Redactor(secretValues(deps.env));

    const note = (type: "auto-restart" | "manual", text: string) => {
      RunLog.open(runDir, night, { redactor }).append({ role: "supervisor", type, text });
    };

    const last = RunLog.open(runDir, night, { redactor }).lastEvent;
    if (last !== undefined && last.type !== "night.end") {
      note("manual", "human restart of an unfinished night");
    }

    const supervisor = supervise(
      { start: () => deps.spawnShift(shiftArgs), sleep: deps.sleep, note },
      { maxRestarts: MAX_RESTARTS, backoffMs: BACKOFF_MS },
    );
    deps.onSignal((signal) => { supervisor.stop(signal); });
    const result = await supervisor.done;
    io.stdout.write("supervisor: " + result.restarts + " restarts, exit code " + result.exitCode + "\n");
    return result.exitCode;
  } catch (e) {
    io.stderr.write("strictly night: " + (e instanceof Error ? e.message : String(e)) + "\n");
    return 1;
  }
}
