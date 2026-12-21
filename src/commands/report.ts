import * as path from "node:path";
import { parseArgs } from "node:util";
import { loadConfig, type StrictlyConfig } from "../config.js";
import { nightId } from "../util/time.js";
import { createGitHubClient } from "../github/client.js";
import { Ledger } from "../ledger/ledger.js";
import { openPromotionLedger } from "../gate/promotion.js";
import { writeNightSettings } from "../migrate/night-settings.js";
import { morningReport, type MorningSetup } from "../report/morning.js";
import type { ReportPoster } from "../report/publish.js";
import type { ReporterSetup } from "../report/reporter.js";
import type { Io } from "./io.js";

const USAGE = "Usage: strictly report [--config <file>] [--night <yyyy-mm-dd>] [--no-post] [--template]";

export type ReportCommandDeps = {
  env: NodeJS.ProcessEnv;
  now: () => Date;
  github?: (token: string, repo: string) => ReportPoster["github"];
  tirionCommand?: string;
  tirionArgs?: readonly string[];
};

export function reporterFor(input: {
  config: StrictlyConfig;
  root: string;
  stateDir: string;
  runDir: string;
  night: string;
  model: string | undefined;
  command?: string;
  commandArgs?: readonly string[];
  note: (text: string) => void;
}): ReporterSetup | undefined {
  if (!input.config.report.agent) {
    return undefined;
  }
  if (input.model === undefined) {
    input.note("the Reporter agent cannot start: every model has reached its daily limit");
    return undefined;
  }
  let settingsPath: string;
  try {
    settingsPath = writeNightSettings({
      stateDir: input.stateDir,
      itemId: "reporter-" + input.night,
      basePath: path.resolve(input.root, input.config.tirion.settingsBase),
      authFrom: input.config.tirion.authFrom,
      allowEdits: [],
      denyEdits: ["**"],
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    input.note("the Reporter agent cannot start: " + msg);
    return undefined;
  }
  const setup: ReporterSetup = {
    workDir: path.join(input.runDir, "reporter"),
    settingsPath,
    model: input.model,
    maxRequests: input.config.report.maxRequests,
    timeoutSec: input.config.report.timeoutMin * 60,
    command: input.command ?? input.config.tirion.command,
  };
  if (input.commandArgs !== undefined) {
    return { ...setup, commandArgs: input.commandArgs };
  }
  return setup;
}

const DEFAULT_DEPS: ReportCommandDeps = { env: process.env, now: () => new Date() };

export async function reportCommand(
  args: string[],
  io: Io,
  deps: ReportCommandDeps = DEFAULT_DEPS,
): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      options: {
        config: { type: "string" },
        night: { type: "string" },
        "no-post": { type: "boolean" },
        template: { type: "boolean" },
      },
      strict: true,
      allowPositionals: false,
    });
  } catch (e: unknown) {
    io.stderr.write((e instanceof Error ? e.message : String(e)) + "\n" + USAGE + "\n");
    return 2;
  }
  const configArg = parsed.values.config;
  const nightArg = parsed.values.night;
  const noPost = parsed.values["no-post"] === true;
  const template = parsed.values.template === true;

  if (nightArg !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(nightArg)) {
    io.stderr.write(USAGE + "\n");
    return 2;
  }

  let ledger: Ledger | undefined;
  let promotions: ReturnType<typeof openPromotionLedger> | undefined;

  try {
    const configPath = path.resolve(configArg ?? "strictly.config.json");
    const cfg = loadConfig({ path: configPath });
    const root = path.dirname(configPath);
    const stateDir = path.join(root, "state");
    const night = nightArg ?? nightId(deps.now());
    const runDir = path.join(root, "runs", night);

    const post = cfg.report.post && !noPost;
    const token = deps.env.GITHUB_TOKEN ?? "";
    if (post && token === "") {
      io.stderr.write("strictly report: GITHUB_TOKEN is not set (use --no-post to write the file only)\n");
      return 1;
    }

    promotions = openPromotionLedger(path.join(stateDir, "promotions.jsonl"));
    ledger = post ? Ledger.open(path.join(stateDir, "ledger.db")) : undefined;
    const github = post
      ? deps.github?.(token, cfg.target.githubRepo) ?? createGitHubClient({ token, repo: cfg.target.githubRepo })
      : undefined;

    const note = (text: string): void => {
      io.stdout.write(text + "\n");
    };

    const reporter = template
      ? undefined
      : reporterFor({
          config: cfg,
          root,
          stateDir,
          runDir,
          night,
          model: cfg.models.order[0],
          command: deps.tirionCommand,
          commandArgs: deps.tirionArgs,
          note,
        });

    const morningSetup: MorningSetup = {
      night,
      stateDir,
      runDir,
      promotions,
      ...(reporter !== undefined ? { reporter } : {}),
      ...(ledger !== undefined && github !== undefined ? { poster: { github, ledger } } : {}),
      log: note,
    };

    const result = await morningReport(morningSetup);
    io.stdout.write("morning report: " + result.file + "\n");
    if (result.url !== undefined) {
      io.stdout.write("issue: " + result.url + "\n");
    }
    return 0;
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    io.stderr.write("strictly report: " + msg + "\n");
    return 1;
  } finally {
    ledger?.close();
    promotions?.close?.();
  }
}
