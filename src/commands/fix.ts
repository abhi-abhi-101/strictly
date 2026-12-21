import { parseArgs } from "node:util";
import path from "node:path";
import fs from "node:fs";
import { git, addWorktree, removeWorktree } from "../git/worktree.js";
import { loadConfig } from "../config.js";
import { prove, type FullProof } from "../prove/prover.js";
import { loadTypeScript, type TsModule } from "../prove/load-ts.js";
import { surveyStrictErrors } from "../survey/strict-errors.js";
import { surveyShortcuts } from "../survey/shortcuts.js";
import { Ledger } from "../ledger/ledger.js";
import { fixTurn } from "../migrate/migrator.js";
import { runFixLoop, viewOf, type FixLoopResult } from "../migrate/fix-loop.js";
import type { Job, StrictFlag, WorkItem } from "../types.js";
import type { Io } from "./io.js";

export type FixDeps = {
  loadTypeScript: (dir: string) => { ts: TsModule; version: string };
  tirionCommand?: string;
  tirionArgs?: readonly string[];
  graceSec?: number;
  now: () => number;
};

const USAGE = "Usage: strictly fix <path> [--flag noImplicitAny|strictNullChecks] [--job ratchet|shortcut] [--config <file>] [--model <name>] [--rounds <n>] [--json <out>] [--keep]";

function isJob(v: string): v is Job {
  return v === "ratchet" || v === "shortcut";
}

function isFlag(v: string): v is StrictFlag {
  return v === "noImplicitAny" || v === "strictNullChecks";
}

function exitCode(result: FixLoopResult): number {
  if (result.status === "no-change") {
    return 30;
  }
  if (result.status === "tirion-failed") {
    return 40;
  }
  const tier = result.view?.tier;
  if (tier === "A") {
    return 0;
  }
  if (tier === "BLOCKED") {
    return 20;
  }
  return 10;
}

const DEFAULT_DEPS: FixDeps = { loadTypeScript, now: Date.now };

export async function fixCommand(args: string[], io: Io, deps: FixDeps = DEFAULT_DEPS): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      options: {
        flag: { type: "string" },
        job: { type: "string" },
        config: { type: "string" },
        model: { type: "string" },
        rounds: { type: "string" },
        json: { type: "string" },
        keep: { type: "boolean" },
      },
      allowPositionals: true,
      strict: true,
    });
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    io.stderr.write(message + "\n" + USAGE + "\n");
    return 2;
  }

  const { flag, job: jobArg, config: configArg, model: modelArg, rounds, json, keep } = parsed.values;
  const positionals = parsed.positionals;

  if (positionals.length !== 1 ||
      path.isAbsolute(positionals[0]) ||
      positionals[0].includes("\\") ||
      positionals[0].split("/").includes("..") ||
      (jobArg && !isJob(jobArg)) ||
      (flag && !isFlag(flag)) ||
      (rounds && !/^[0-5]$/.test(rounds))) {
    io.stderr.write(USAGE + "\n");
    return 2;
  }

  const filePath = positionals[0];
  const job = (jobArg && isJob(jobArg)) ? jobArg : "ratchet";

  let repoDir: string | undefined;
  let ledger: Ledger | undefined;
  let baseWt: string | undefined;
  let itemWt: string | undefined;
  let lastProof: FullProof | undefined;

  try {
    const configPath = path.resolve(configArg ?? "strictly.config.json");
    const config = loadConfig({ path: configPath });
    const root = path.dirname(configPath);
    repoDir = path.resolve(root, config.target.repoDir);
    const repo = repoDir;
    const tsconfig = config.target.buildTsconfig;
    const stateDir = path.join(root, "state");
    const baseSha = (await git(repo, ["rev-parse", "HEAD"])).trim();
    const { ts } = deps.loadTypeScript(repo);

    let item: WorkItem;
    if (job === "ratchet") {
      const chosenFlag: StrictFlag = flag !== undefined && isFlag(flag) ? flag : config.ratchet.flags[0];
      const strictErrors = surveyStrictErrors(ts, repo, tsconfig, [chosenFlag]);
      const fileData = strictErrors[0]?.files[filePath];
      if (!fileData) {
        io.stdout.write("nothing to fix: " + filePath + " has no " + chosenFlag + " errors\n");
        return 0;
      }
      item = {
        id: "ratchet:" + chosenFlag + ":" + filePath,
        job: "ratchet",
        flag: chosenFlag,
        path: filePath,
        strictErrors: fileData.codes,
        diagnostics: fileData.messages,
        shortcuts: [],
        sonarIssues: [],
      };
    } else {
      const foundList = await surveyShortcuts(ts, repo, [filePath], deps.now());
      const found = foundList[0];
      if (!found || found.shortcuts.length === 0) {
        io.stdout.write("nothing to fix: " + filePath + " has no shortcuts\n");
        return 0;
      }
      item = {
        id: "shortcut:" + filePath,
        job: "shortcut",
        path: filePath,
        strictErrors: {},
        shortcuts: found.shortcuts.map(({ kind, line, ageDays }) => ({ kind, line, ageDays })),
        sonarIssues: [],
      };
    }

    io.stdout.write("item: " + item.id + "\n");
    io.stdout.write("base: " + baseSha + "\n");

    const base = await addWorktree(repo, "fix-base", baseSha);
    baseWt = base;
    const wt = await addWorktree(repo, "fix-item", baseSha);
    itemWt = wt;
    ledger = Ledger.open(path.join(stateDir, "ledger.db"));

    const settingsBase = path.resolve(root, config.tirion.settingsBase);
    const authFrom = config.tirion.authFrom;
    const model = modelArg ?? config.models.order[0];
    const timeoutSec = config.limits.tirionTimeoutMin * 60 - 60;
    const tirionCommand = deps.tirionCommand ?? config.tirion.command;
    const tirionArgs = deps.tirionArgs;

    const ctx = {
      ledger,
      stateDir,
      settingsBase,
      authFrom,
      model,
      timeoutSec,
      command: tirionCommand,
      commandArgs: tirionArgs,
      graceSec: deps.graceSec,
      log: (event: string, data: Record<string, string | number | boolean>) => {
        io.stdout.write("  " + event + " " + JSON.stringify(data) + "\n");
      },
    };

    const maxRepairRounds = rounds === undefined ? config.limits.maxRepairRounds : Number(rounds);
    const firstTurnRequests = config.tirion.firstTurnRequests;
    const repairTurnRequests = config.tirion.repairTurnRequests;
    const maxPlainCasts = config.tiers.maxPlainCastsForTierA;
    const ratchetFlags = config.ratchet.flags;

    const result = await runFixLoop(
      {
        turn: (t) => fixTurn(ctx, { item, worktree: wt, baseSha, ...t }),
        prove: async (changed) => {
          const p = prove(ts, item, base, wt, changed, {
            tsconfig,
            flags: ratchetFlags,
            maxPlainCastsForTierA: maxPlainCasts,
          });
          if (p.kind !== "full") {
            throw new Error("expected a full proof");
          }
          lastProof = p;
          return viewOf(p);
        },
        diff: () => git(wt, ["diff", "-U0", baseSha, "--", item.path]),
      },
      {
        item,
        maxRepairRounds,
        firstTurnRequests,
        repairTurnRequests,
        maxPlainCasts,
      }
    );

    for (const r of result.rounds) {
      const tierStr = r.tier === "NOCHANGE" ? "no change" : "tier " + r.tier;
      const reasonsStr = r.reasons.length > 0 ? " (" + r.reasons.join("; ") + ")" : "";
      io.stdout.write("round " + r.round + " " + r.purpose + ": " + r.turnKind + ", " + r.requests + " requests, " + r.changed + " files changed, " + tierStr + reasonsStr + "\n");
    }

    let resultDesc = "";
    if (result.status === "proved") {
      resultDesc = "tier " + result.view?.tier;
    } else if (result.status === "no-change") {
      resultDesc = "no change";
    } else {
      resultDesc = "Tirion stopped: " + (result.stopKind ?? "unknown");
    }
    resultDesc += ", " + result.requests + " requests, session " + (result.sessionId ?? "none") + "\n";
    io.stdout.write("result: " + resultDesc);

    if (result.summary?.summary && result.summary.summary.trim() !== "") {
      io.stdout.write("summary: " + result.summary.summary + "\n");
    }
    if (result.summary?.runtimeChange) {
      io.stdout.write("runtime change: " + result.summary.runtimeChange + "\n");
    }

    if (json) {
      const jsonPath = path.resolve(json);
      fs.mkdirSync(path.dirname(jsonPath), { recursive: true });
      fs.writeFileSync(jsonPath, JSON.stringify({ item, baseSha, result, proof: lastProof ?? null }, null, 2) + "\n", "utf8");
      io.stdout.write("wrote " + jsonPath + "\n");
    }

    if (keep) {
      io.stdout.write("worktree kept: " + wt + "\n");
    }

    return exitCode(result);

  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    io.stderr.write("strictly fix: " + message + "\n");
    return 1;
  } finally {
    ledger?.close();
    if (repoDir) {
      if (baseWt) {
        try {
          await removeWorktree(repoDir, "fix-base");
        } catch (e: unknown) {
          io.stderr.write("strictly fix: cleanup failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
        }
      }
      if (itemWt && !keep) {
        try {
          await removeWorktree(repoDir, "fix-item");
        } catch (e: unknown) {
          io.stderr.write("strictly fix: cleanup failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
        }
      }
    }
  }
}
