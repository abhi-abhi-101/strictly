import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadConfig } from "../config.js";
import { git } from "../git/worktree.js";
import { nightId } from "../util/time.js";
import { readEvents } from "../log/read-events.js";
import { verifyRun } from "../log/verify-run.js";
import { readForge } from "../crew/local-forge.js";
import { loadQueue } from "../crew/night.js";
import { readItemState } from "../crew/state.js";
import { checklistText, plugChecks, verdictLine, type PlugEvidence } from "../tools/plug-check.js";
import type { Io } from "./io.js";

const USAGE = "Usage: strictly plug-test [--fake-tirion]";
const FAKE_TAG = "MODE: FAKE TIRION (for CI) ";

export type PlugRun = {
  root: string;
  target: string;
  config: string;
  stateDir: string;
  runDir: string;
  night: string;
};

export const FAKE_SCRIPT = {
  turns: [
    { scenario: "hang" },
    {
      scenario: "ok",
      writes: {
        "src/a.ts":
          "export function double(n: number) {\n  return n * 2;\n}\n",
        "strict-files.json":
          "{\"noImplicitAny\": [\"src/a.ts\"], \"strictNullChecks\": []}\n"
      }
    },
    {
      scenario: "ok",
      writes: {
        "src/b.ts":
          "import { double } from \"./a.js\";\n\nexport function quadruple(n: number) {\n  return double(double(n));\n}\n",
        "strict-files.json":
          "{\"noImplicitAny\": [\"src/b.ts\"], \"strictNullChecks\": []}\n"
      }
    }
  ]
} as const;

export async function preparePlugRun(
  repoRoot: string,
  now: Date,
  fake: boolean,
  tirionCommand = "tirion"
): Promise<PlugRun> {
  const root = path.join(
    repoRoot,
    "state",
    "plug-test",
    now.toISOString().replace(/[:.]/g, "-")
  );
  const target = path.join(root, "target");
  fs.cpSync(
    path.join(repoRoot, "examples", "plug-test-target"),
    target,
    { recursive: true }
  );

  await git(target, ["init", "-q", "-b", "main"]);
  await git(target, ["config", "user.name", "Plug test"]);
  await git(target, ["config", "user.email", "plug-test@example.com"]);
  await git(target, ["add", "."]);
  await git(target, ["commit", "-q", "-m", "Plug test target"]);

  const remoteGit = path.join(root, "remote.git");
  await git(target, ["init", "-q", "--bare", remoteGit]);
  await git(target, ["remote", "add", "origin", remoteGit]);
  await git(target, ["push", "-q", "origin", "main"]);

  if (fake) {
    fs.writeFileSync(
      path.join(root, "script.json"),
      JSON.stringify(FAKE_SCRIPT, null, 2)
    );
    const fakeTirionScript =
      "#!/bin/sh\nexec \"" +
      process.execPath +
      "\" \"" +
      path.join(repoRoot, "test", "fake-tirion.ts") +
      "\" --fake-script \"" +
      path.join(root, "script.json") +
      "\" \"$@\"\n";
    fs.writeFileSync(path.join(root, "fake-tirion.sh"), fakeTirionScript, {
      mode: 0o755
    });
    const authToml =
      "[provider_profiles.google.authentication.primary]\nsource = \"stored\"\n";
    fs.writeFileSync(path.join(root, "auth.toml"), authToml);
  }

  const night = nightId(now);
  const configObj: Record<string, unknown> = {
    target: {
      repoDir: "target",
      githubRepo: "local/plug-test",
      buildTsconfig: "tsconfig.json"
    },
    git: {
      authorEmail: "plug-test@example.com"
    },
    ratchet: {
      flags: ["noImplicitAny"]
    },
    limits: {
      maxModelRequestsPerNight: 100,
      paceSecondsBetweenItems: 0,
      maxRepairRounds: 1
    },
    tirion: {
      command: fake ? path.join(root, "fake-tirion.sh") : tirionCommand,
      settingsBase: path.join(repoRoot, "config", "tirion-night.toml"),
      ...(fake ? { authFrom: path.join(root, "auth.toml") } : {})
    },
    sonar: {
      organization: "CHANGE_ME",
      projectKeyTarget: "CHANGE_ME",
      projectKeyCrew: "CHANGE_ME"
    }
  };

  const configPath = path.join(root, "strictly.config.json");
  fs.writeFileSync(configPath, JSON.stringify(configObj, null, 2));

  return {
    root,
    target,
    config: configPath,
    stateDir: path.join(root, "state"),
    runDir: path.join(root, "runs", night),
    night
  };
}

export function gatherEvidence(run: PlugRun, interruptedItem: string): PlugEvidence {
  const eventsFile = path.join(run.runDir, "events.jsonl");
  const events = readEvents(eventsFile);
  const verify = verifyRun(run.runDir);
  const forge = readForge(path.join(run.stateDir, "local-forge.json"));
  const queue = loadQueue(run.stateDir, run.night);
  const outcomes: Record<string, string | undefined> = {};
  if (queue?.items) {
    for (const item of queue.items) {
      const state = readItemState(run.stateDir, item.id);
      outcomes[item.id] = state?.status;
    }
  }
  const interrupted = { item: interruptedItem, step: 3 };
  return { events, verify, forge, outcomes, interrupted };
}

function startNight(
  repoRoot: string,
  run: PlugRun,
  detached: boolean
): ChildProcess {
  const outputLog = path.join(run.root, "night-output.txt");
  const fd = fs.openSync(outputLog, "a");
  const child = spawn(
    process.execPath,
    [
      path.join(repoRoot, "dist", "cli.js"),
      "shift",
      "--local",
      "--config",
      run.config,
      "--max-items",
      "2"
    ],
    {
      cwd: repoRoot,
      detached,
      stdio: ["ignore", fd, fd]
    }
  );
  fs.closeSync(fd);
  return child;
}

async function waitFor<T>(
  find: () => T | undefined,
  timeoutMs: number,
  pollMs: number
): Promise<T | undefined> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = find();
    if (res !== undefined) {
      return res;
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  return undefined;
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve(true);
      return;
    }
    const timer = setTimeout(() => {
      resolve(false);
    }, timeoutMs);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

export async function plugTestCommand(
  args: string[],
  io: Io,
  repoRoot: string = path.resolve(fileURLToPath(new URL("../..", import.meta.url)))
): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      options: {
        "fake-tirion": { type: "boolean" }
      },
      strict: true,
      allowPositionals: false
    });
  } catch (e: unknown) {
    io.stderr.write((e instanceof Error ? e.message : String(e)) + "\n" + USAGE + "\n");
    return 2;
  }

  const fake = parsed.values["fake-tirion"] === true;
  const tag = fake ? FAKE_TAG : "";
  const say = (line: string): void => {
    io.stdout.write(tag + line + "\n");
  };
  const pullPlug = (pid: number): void => {
    try {
      process.kill(-pid, "SIGKILL");
    } catch (e: unknown) {
      say("the process group was already gone: " + (e instanceof Error ? e.message : String(e)));
    }
  };

  let tirionCommand: string | undefined;
  if (!fake) {
    try {
      tirionCommand = loadConfig({ path: path.join(repoRoot, "strictly.config.json") }).tirion.command;
    } catch (e: unknown) {
      io.stdout.write("PLUG TEST: FAIL (" + (e instanceof Error ? e.message : String(e)) + ")\n");
      return 1;
    }
    const res = spawnSync(tirionCommand, ["--version"], { encoding: "utf8" });
    if (res.error || res.status !== 0) {
      io.stdout.write(
        "PLUG TEST: SKIPPED (Tirion is not installed or does not start; this test never reports PASS without it)\n"
      );
      return 0;
    }
  }

  try {
    const run = await preparePlugRun(repoRoot, new Date(), fake, tirionCommand);
    say("target ready: " + run.target);

    const first = startNight(repoRoot, run, true);
    const firstPid = first.pid;
    if (firstPid === undefined) {
      io.stdout.write("PLUG TEST: FAIL (the night did not start)\n");
      return 1;
    }
    say("night started (process " + firstPid + ")");

    const eventsFile = path.join(run.runDir, "events.jsonl");
    const fixStart = await waitFor(
      () => {
        const events = readEvents(eventsFile);
        const ev = events.find(
          (e) => e.type === "step.start" && e.step === "fix"
        );
        return ev;
      },
      fake ? 120000 : 600000,
      250
    );

    const interruptedItem = fixStart?.item;
    if (interruptedItem === undefined) {
      pullPlug(firstPid);
      say("the first fix step never started");
      io.stdout.write("PLUG TEST: FAIL (the night did not reach step 3)\n");
      return 1;
    }

    const sessionEvent = await waitFor(
      () => {
        const events = readEvents(eventsFile);
        return events.find(
          (e) => e.type === "tirion.session" && e.item === interruptedItem
        );
      },
      fake ? 60000 : 300000,
      250
    );

    if (sessionEvent === undefined) {
      pullPlug(firstPid);
      say("Tirion never started");
      io.stdout.write("PLUG TEST: FAIL (Tirion never started)\n");
      return 1;
    }

    pullPlug(firstPid);
    say("PLUG PULLED during step 3 of 6 (Tirion session running) at " + new Date().toISOString());
    await waitForExit(first, 10000);

    const second = startNight(repoRoot, run, false);
    if (second.pid === undefined) {
      io.stdout.write("PLUG TEST: FAIL (the night did not start again)\n");
      return 1;
    }
    say("night started again (process " + second.pid + ")");
    if (!(await waitForExit(second, fake ? 120000 : 1800000))) {
      second.kill("SIGKILL");
      say("the restarted night did not end in time");
    }

    const checks = plugChecks(gatherEvidence(run, interruptedItem));
    for (const line of checklistText(checks).trimEnd().split("\n")) {
      say(line);
    }
    say("run folder: " + run.root);
    io.stdout.write(verdictLine(checks) + (fake ? " (fake Tirion)" : "") + "\n");
    return checks.every((check) => check.pass) ? 0 : 1;
  } catch (e: unknown) {
    io.stdout.write("PLUG TEST: FAIL (" + (e instanceof Error ? e.message : String(e)) + ")\n");
    return 1;
  }
}
