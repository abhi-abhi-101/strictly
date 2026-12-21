import * as path from "node:path";
import * as fs from "node:fs";
import { parseArgs } from "node:util";
import { loadTypeScript, type TsModule } from "../prove/load-ts.js";
import { loadConfig, requireNightLimits, secretValues, type StrictlyConfig } from "../config.js";
import { nightId } from "../util/time.js";
import { Redactor } from "../util/redact.js";
import { RunLog } from "../log/runlog.js";
import { Ledger } from "../ledger/ledger.js";
import { fetchBase, addWorktree, resetWorktree, removeWorktree, git } from "../git/worktree.js";
import { STRICT_FILES, parseStrictFiles } from "../prove/scope.js";
import { survey } from "../survey/surveyor.js";
import { planQueue } from "../plan/planner.js";
import { initialBrief } from "../plan/brief.js";
import { createGitHubClient } from "../github/client.js";
import { openPromotionLedger } from "../gate/promotion.js";
import { loadQueue } from "../crew/night.js";
import { runShift, countsText, type ShiftDeps } from "../crew/shift.js";
import { runItemWorkflow, type ItemSteps } from "../crew/item-workflow.js";
import { surveyStep, briefStep, fixStep, type StepContext } from "../crew/item-steps.js";
import { proveStep } from "../crew/prove-step.js";
import { gateStep } from "../crew/gate-step.js";
import { promoteStep } from "../crew/promote-step.js";
import { surveyDeps, proveDeps, type Target } from "../crew/target.js";
import { currentModel, fixDeps, modelPool, repairDep, type TirionSetup } from "../crew/tirion-deps.js";
import { gateDeps, promoteDeps, type GateSetup } from "../crew/gate-deps.js";
import { localForge } from "../crew/local-forge.js";
import { nightHistory, type NightHistory } from "../crew/history.js";
import { createSonarClient, type SonarClient } from "../sonar/client.js";
import { morningReport } from "../report/morning.js";
import type { WorkItem } from "../types.js";
import type { Io } from "./io.js";
import { reporterFor } from "./report.js";

export type ShiftCommandDeps = {
  loadTypeScript: (dir: string) => { ts: TsModule; version: string };
  env: NodeJS.ProcessEnv;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  github?: (token: string, repo: string) => GateSetup["github"];
  tirionCommand?: string;
  tirionArgs?: readonly string[];
  graceSec?: number;
  pollMs?: number;
};

const USAGE = "Usage: strictly shift [--config <file>] [--dry-run] [--local] [--max-items <n>]";

export function isLocalPath(url: string): boolean {
  return url.startsWith("file://") || !/^[^/]*:/.test(url);
}

type NightSetup = {
  config: StrictlyConfig;
  root: string;
  repoDir: string;
  stateDir: string;
  night: string;
  ts: TsModule;
  sonar: { client: SonarClient; projectKey: string } | undefined;
  maxItems: number;
  github: GateSetup["github"];
  local: boolean;
};

function readStrictFiles(dir: string): Record<string, string[]> {
  const p = path.join(dir, STRICT_FILES);
  if (!fs.existsSync(p)) {
    return {};
  }
  const text = fs.readFileSync(p, "utf8");
  const parsed = parseStrictFiles(text);
  if (parsed === null) {
    throw new Error(STRICT_FILES + " does not parse");
  }
  return parsed;
}

export function sonarSetup(config: StrictlyConfig, env: NodeJS.ProcessEnv): { client: SonarClient; projectKey: string } | undefined {
  const token = env.SONAR_TOKEN;
  if (!token || token.trim() === "") {
    return undefined;
  }
  if (config.sonar.organization === "CHANGE_ME" || config.sonar.projectKeyTarget === "CHANGE_ME") {
    return undefined;
  }
  return {
    client: createSonarClient({
      host: config.sonar.host,
      token,
      organization: config.sonar.organization,
    }),
    projectKey: config.sonar.projectKeyTarget,
  };
}

async function planAt(
  dir: string,
  ts: TsModule,
  config: StrictlyConfig,
  sonar: ReturnType<typeof sonarSetup>,
  maxItems: number,
  now: number,
  history?: NightHistory,
): Promise<ReturnType<typeof planQueue>> {
  const surveyed = await survey({
    tsm: ts,
    repoDir: dir,
    tsconfig: config.target.buildTsconfig,
    flags: config.ratchet.flags,
    strictFiles: readStrictFiles(dir),
    jobs: {
      ratchet: config.jobs.ratchet.enabled,
      shortcut: config.jobs.shortcut.enabled,
      sonar: config.jobs.sonar.enabled && sonar !== undefined,
    },
    sonar: sonar === undefined || !config.jobs.sonar.enabled ? undefined : {
      client: sonar.client,
      projectKey: sonar.projectKey,
      rules: config.jobs.sonar.rules,
    },
    now,
    openPrPaths: history?.openPrPaths,
  });
  return planQueue(surveyed.items, { maxItems, failedNights: history?.failedNights });
}

async function openTarget(repoDir: string, sha: string, ts: TsModule, config: StrictlyConfig): Promise<Target> {
  const baseWt = await addWorktree(repoDir, "night-base", sha);
  const itemWt = await addWorktree(repoDir, "night-item", sha);
  return {
    ts,
    baseWt,
    itemWt,
    tsconfig: config.target.buildTsconfig,
    flags: config.ratchet.flags,
    maxPlainCasts: config.tiers.maxPlainCastsForTierA,
  };
}

function toolLog(log: RunLog, role: string): (event: string, data: Record<string, string | number | boolean>) => void {
  return (event, data) => {
    const item = typeof data.item === "string" ? data.item : undefined;
    if (event === "tirion-session") {
      log.append({
        role,
        type: "tirion.session",
        text: "Tirion session " + String(data.sessionId) + (item === undefined ? "" : " for " + item),
        data,
        item,
      });
    } else {
      const entries: string[] = [];
      for (const [k, v] of Object.entries(data)) {
        if (k !== "item") {
          entries.push(k + " " + String(v));
        }
      }
      log.append({
        role,
        type: "note",
        text: event + ": " + entries.join(", "),
        data,
        item,
      });
    }
  };
}

async function dryRun(
  io: Io,
  repoDir: string,
  night: string,
  plan: (dir: string) => Promise<{ queue: WorkItem[]; skipped: { id: string; reason: string }[] }>,
  baseBranch: string,
): Promise<number> {
  const sha = await fetchBase(repoDir, baseBranch);
  const dir = await addWorktree(repoDir, "dry-run", sha);
  try {
    const planned = await plan(dir);
    io.stdout.write(
      "night " + night + " at " + sha.slice(0, 7) + ": queue of " + planned.queue.length + ", " + planned.skipped.length + " set aside\n",
    );
    for (const item of planned.queue) {
      io.stdout.write("  " + item.id + "\n");
    }
    for (const s of planned.skipped) {
      io.stdout.write("  set aside " + s.id + ": " + s.reason + "\n");
    }
    return 0;
  } finally {
    await removeWorktree(repoDir, "dry-run");
  }
}

async function runNight(io: Io, deps: ShiftCommandDeps, setup: NightSetup): Promise<number> {
  const { config, root, repoDir, stateDir, night, ts, sonar, maxItems, github, local } = setup;
  const ledger = Ledger.open(path.join(stateDir, "ledger.db"));
  const promotions = openPromotionLedger(path.join(stateDir, "promotions.jsonl"));
  const runDir = path.join(root, "runs", night);
  const log = RunLog.open(runDir, night, { redactor: new Redactor(secretValues(deps.env)) });
  const pool = modelPool(config.models.order);
  const note = (text: string): void => {
    log.append({ role: "reporter", type: "note", text });
  };

  let targetCache: Promise<Target> | undefined;
  const targetAt = async (sha: string): Promise<Target> => {
    if (targetCache === undefined) {
      targetCache = openTarget(repoDir, sha, ts, config);
    }
    return targetCache;
  };

  const tirion: TirionSetup = {
    ledger,
    stateDir,
    settingsBase: path.resolve(root, config.tirion.settingsBase),
    authFrom: config.tirion.authFrom,
    timeoutSec: config.limits.tirionTimeoutMin * 60 - 60,
    firstTurnRequests: config.tirion.firstTurnRequests,
    repairTurnRequests: config.tirion.repairTurnRequests,
    maxRepairRounds: config.limits.maxRepairRounds,
    command: deps.tirionCommand ?? config.tirion.command,
    commandArgs: deps.tirionArgs,
    graceSec: deps.graceSec,
    log: toolLog(log, "migrator"),
    now: deps.now,
    sleep: deps.sleep,
  };

  const shiftDeps: ShiftDeps = {
    plan: async () => {
      const sha = await fetchBase(repoDir, config.target.baseBranch);
      const t = await targetAt(sha);
      await resetWorktree(t.baseWt, sha);
      const history = await nightHistory(ledger.listItemsBefore(night), (n) => github.getPr(n));
      const planned = await planAt(t.baseWt, ts, config, sonar, maxItems, deps.now().getTime(), history);
      return { baseSha: sha, items: planned.queue, skipped: planned.skipped };
    },
    runItem: async (item) => {
      ledger.upsertItem({ night, id: item.id, job: item.job, flag: item.flag ?? null, path: item.path });
      const queue = loadQueue(stateDir, night);
      if (queue === undefined) {
        throw new Error("no queue for night " + night);
      }
      const t = await targetAt(queue.baseSha);
      const index = queue.items.findIndex((i) => i.id === item.id);
      const position = index >= 0 ? { index: index + 1, total: queue.items.length } : undefined;
      const gate: GateSetup = {
        github,
        sonar,
        ledger,
        promotions,
        night,
        remote: "origin",
        baseBranch: config.target.baseBranch,
        author: { name: config.git.authorName, email: config.git.authorEmail },
        commitDate: queue.startedAt,
        repoDir,
        itemWt: t.itemWt,
        tsconfig: config.target.buildTsconfig,
        requiredChecks: local ? [] : config.gate.requiredChecks,
        proofCheck: "strictly-proof",
        gateTimeoutMs: config.limits.gateTimeoutMin * 60000,
        pollMs: deps.pollMs ?? 30000,
        maxRepairRounds: config.limits.maxRepairRounds,
        maxMerges: config.limits.maxMergesPerNight,
        log: toolLog(log, "gatekeeper"),
        sleep: deps.sleep,
      };
      const ctx: StepContext = {
        night,
        stateDir,
        now: deps.now,
        log: (input) => {
          log.append(input);
        },
      };
      const steps: ItemSteps = {
        survey: (id) => surveyStep(ctx, surveyDeps(t, () => fetchBase(repoDir, config.target.baseBranch), () => deps.now().getTime()), id),
        brief: (id) => briefStep(ctx, { brief: (it) => initialBrief(it, { maxPlainCasts: config.tiers.maxPlainCastsForTierA }) }, id),
        fix: (id) => fixStep(ctx, fixDeps(t, tirion, pool), id),
        prove: (id) => proveStep(ctx, proveDeps(t), id),
        gate: (id) => gateStep(ctx, gateDeps(gate, repairDep(t, tirion, pool), position), id),
        promote: (id) => promoteStep(ctx, promoteDeps(gate), id),
      };
      const result = await runItemWorkflow(steps, item.id, {
        night,
        stateDir,
        journalFile: path.join(stateDir, "items.db"),
        attempt: 1,
        now: deps.now,
        log: ctx.log,
        deadline: new Date(deps.now().getTime() + config.limits.itemTimeboxMin * 60000),
      });
      return result.itemStatus;
    },
    report: async () => {
      const reporter = reporterFor({
        config,
        root,
        stateDir,
        runDir,
        night,
        model: currentModel(pool),
        command: deps.tirionCommand,
        commandArgs: deps.tirionArgs,
        note,
      });
      const result = await morningReport({
        night,
        stateDir,
        runDir,
        promotions,
        ...(reporter === undefined ? {} : { reporter }),
        ...(config.report.post ? { poster: { github, ledger } } : {}),
        log: note,
      });
      return result.url ?? result.file;
    },
    sleep: deps.sleep,
    now: deps.now,
  };

  try {
    const result = await runShift(shiftDeps, {
      night,
      stateDir,
      journalFile: path.join(stateDir, "night.db"),
      log,
      nightHours: config.limits.nightHours,
      untouchedHours: config.limits.untouchedHours,
      maxModelRequestsPerNight: config.limits.maxModelRequestsPerNight,
      paceSeconds: config.limits.paceSecondsBetweenItems,
    });

    if (result.status === "refused") {
      io.stderr.write("strictly shift: night " + night + " is already running in process " + result.holder.pid + "\n");
      return 3;
    }

    io.stdout.write(
      "night " + night + (result.resumed ? " picked up again" : "") + ": " + countsText(result.counts) + "\n",
    );
    if (result.reportedTo !== undefined) {
      io.stdout.write("report: " + result.reportedTo + "\n");
    }
    return 0;
  } finally {
    ledger.close();
    if (targetCache !== undefined) {
      try {
        await removeWorktree(repoDir, "night-item");
      } catch (e: unknown) {
        io.stderr.write("strictly shift: cleanup failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
      }
      try {
        await removeWorktree(repoDir, "night-base");
      } catch (e: unknown) {
        io.stderr.write("strictly shift: cleanup failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
      }
    }
  }
}

const DEFAULT_DEPS: ShiftCommandDeps = {
  loadTypeScript,
  env: process.env,
  now: () => new Date(),
  sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
};

export async function shiftCommand(
  args: string[],
  io: Io,
  deps: ShiftCommandDeps = DEFAULT_DEPS,
): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      options: {
        config: { type: "string" },
        "dry-run": { type: "boolean" },
        local: { type: "boolean" },
        "max-items": { type: "string" },
      },
      strict: true,
      allowPositionals: false,
    });
  } catch (e: unknown) {
    io.stderr.write((e instanceof Error ? e.message : String(e)) + "\n" + USAGE + "\n");
    return 2;
  }

  const maxItemsVal = parsed.values["max-items"];
  if (maxItemsVal !== undefined && !/^[1-9][0-9]{0,2}$/.test(maxItemsVal)) {
    io.stderr.write(USAGE + "\n");
    return 2;
  }

  try {
    const configPath = path.resolve(parsed.values.config ?? "strictly.config.json");
    const config = loadConfig({ path: configPath });
    const root = path.dirname(configPath);
    const repoDir = path.resolve(root, config.target.repoDir);
    const stateDir = path.join(root, "state");
    const night = nightId(deps.now());
    const maxItems = maxItemsVal !== undefined ? Number(maxItemsVal) : config.limits.maxItemsPerNight;
    const ts = deps.loadTypeScript(repoDir).ts;
    const sonar = parsed.values.local ? undefined : sonarSetup(config, deps.env);

    if (parsed.values["dry-run"]) {
      return await dryRun(io, repoDir, night, (dir) => planAt(dir, ts, config, sonar, maxItems, deps.now().getTime()), config.target.baseBranch);
    }

    requireNightLimits(config);
    const setup = { config, root, repoDir, stateDir, night, ts, sonar, maxItems };
    if (parsed.values.local) {
      const origin = await git(repoDir, ["remote", "get-url", "origin"]);
      if (!isLocalPath(origin)) {
        io.stderr.write("strictly shift: --local needs a target whose origin is a folder on this machine, not " + origin + "\n");
        return 1;
      }
      return await runNight(io, deps, { ...setup, github: localForge(path.join(stateDir, "local-forge.json")), local: true });
    }

    const token = deps.env.GITHUB_TOKEN;
    if (!token || token.trim() === "") {
      io.stderr.write("strictly shift: GITHUB_TOKEN is not set\n");
      return 1;
    }
    const github = deps.github?.(token, config.target.githubRepo) ?? createGitHubClient({ token, repo: config.target.githubRepo });
    return await runNight(io, deps, { ...setup, github, local: false });
  } catch (e: unknown) {
    io.stderr.write("strictly shift: " + (e instanceof Error ? e.message : String(e)) + "\n");
    return 1;
  }
}
