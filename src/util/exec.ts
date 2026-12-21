import { spawn } from "node:child_process";

export type RunOptions = {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  input?: string;
  maxBuffer?: number;
};

export type RunResult = {
  ok: boolean;
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
};

export function scrubbedEnv(extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? "",
    LANG: "C.UTF-8",
    NODE_ENV: "test",
    CI: "1",
  };
  for (const [key, value] of Object.entries(extra)) {
    if (typeof value === "string") {
      env[key] = value;
    }
  }
  return env;
}

export async function run(
  cmd: string,
  args: readonly string[],
  options: RunOptions = {}
): Promise<RunResult> {
  const { cwd, env, timeoutMs, input, maxBuffer = 10 * 1024 * 1024 } = options;
  const start = Date.now();
  let stdout = "";
  let stderr = "";
  let timedOut = false;

  return new Promise((resolve) => {
    const child = spawn(cmd, [...args], {
      cwd,
      env,
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
    });

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdin.on("error", () => {});

    let resolved = false;
    const finish = (code: number | null, signal: NodeJS.Signals | null, errorMsg?: string) => {
      if (resolved) return;
      resolved = true;
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      resolve({
        ok: code === 0 && !timedOut,
        code,
        signal,
        stdout,
        stderr: errorMsg ?? stderr,
        durationMs: Date.now() - start,
        timedOut,
      });
    };

    let timer: NodeJS.Timeout | undefined;
    let killTimer: NodeJS.Timeout | undefined;
    if (timeoutMs !== undefined) {
      timer = setTimeout(() => {
        timedOut = true;
        child.kill();
        killTimer = setTimeout(() => child.kill("SIGKILL"), 2000);
      }, timeoutMs);
    }

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
      if (stdout.length > maxBuffer) stdout = stdout.slice(0, maxBuffer);
    });

    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > maxBuffer) stderr = stderr.slice(0, maxBuffer);
    });

    child.on("error", (err) => {
      finish(null, null, err.message);
    });

    child.on("close", (code, signal) => {
      finish(code, signal);
    });

    if (input) {
      child.stdin.write(input);
    }
    child.stdin.end();
  });
}
