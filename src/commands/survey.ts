import { parseArgs } from "node:util";
import path from "node:path";
import fs from "node:fs";
import { parseStrictFiles, STRICT_FILES } from "../prove/scope.js";
import { loadTypeScript, type TsModule } from "../prove/load-ts.js";
import { loadConfig } from "../config.js";
import { createSonarClient } from "../sonar/client.js";
import { survey } from "../survey/surveyor.js";
import type { Io } from "./io.js";

export type SurveyDeps = {
  loadTypeScript: (dir: string) => { ts: TsModule; version: string };
  env: NodeJS.ProcessEnv;
  now: () => number;
};

const USAGE = "Usage: strictly survey [--config <file>] [--json <out>] [--no-sonar]";

const DEFAULT_DEPS: SurveyDeps = { loadTypeScript, env: process.env, now: Date.now };

export async function surveyCommand(
  args: string[],
  io: Io,
  deps: SurveyDeps = DEFAULT_DEPS,
): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      options: {
        config: { type: "string" },
        json: { type: "string" },
        "no-sonar": { type: "boolean" },
      },
      strict: true,
      allowPositionals: false,
    });
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    io.stderr.write(message + "\n" + USAGE + "\n");
    return 2;
  }

  try {
    const configPathArg = parsed.values.config;
    const configPath = path.resolve(configPathArg ?? "strictly.config.json");
    const config = loadConfig({ path: configPath });
    const repoDir = path.resolve(path.dirname(configPath), config.target.repoDir);
    const tsconfig = config.target.buildTsconfig;

    const strictFilesPath = path.join(repoDir, STRICT_FILES);
    let strictFiles: Record<string, string[]> = {};
    if (fs.existsSync(strictFilesPath)) {
      const strictText = fs.readFileSync(strictFilesPath, "utf8");
      const parsedStrict = parseStrictFiles(strictText);
      if (parsedStrict === null) {
        io.stderr.write("strictly survey: strict-files.json does not parse\n");
        return 1;
      }
      strictFiles = parsedStrict;
    }

    let sonarInput:
      | { client: ReturnType<typeof createSonarClient>; projectKey: string; rules: readonly string[] }
      | undefined = undefined;
    const sonarNote = "sonar: skipped (no token, no keys, or turned off)";

    const sonarToken = deps.env.SONAR_TOKEN;
    const hasSonarToken = typeof sonarToken === "string" && sonarToken.length > 0;
    const hasOrg = config.sonar.organization !== "CHANGE_ME";
    const hasProj = config.sonar.projectKeyTarget !== "CHANGE_ME";

    if (
      config.jobs.sonar.enabled &&
      !parsed.values["no-sonar"] &&
      hasSonarToken &&
      hasOrg &&
      hasProj
    ) {
      sonarInput = {
        client: createSonarClient({
          host: config.sonar.host,
          token: sonarToken,
          organization: config.sonar.organization,
        }),
        projectKey: config.sonar.projectKeyTarget,
        rules: config.jobs.sonar.rules,
      };
    }

    const { ts, version } = deps.loadTypeScript(repoDir);
    const result = await survey({
      tsm: ts,
      repoDir,
      tsconfig,
      flags: config.ratchet.flags,
      strictFiles,
      jobs: {
        ratchet: config.jobs.ratchet.enabled,
        shortcut: config.jobs.shortcut.enabled,
        sonar: sonarInput !== undefined,
      },
      sonar: sonarInput,
      now: deps.now(),
    });

    io.stdout.write("survey of " + repoDir + " (TypeScript " + version + ")\n");

    for (const fsSurvey of result.strict) {
      const fileCount = Object.keys(fsSurvey.files).length;
      let totalErrors = 0;
      for (const data of Object.values(fsSurvey.files)) {
        totalErrors += data.count;
      }
      io.stdout.write(
        "ratchet " + fsSurvey.flag + ": " + fileCount + " files, " + totalErrors + " errors\n",
      );
    }

    let shortcutFileCount = 0;
    let shortcutTotal = 0;
    let underMonth = 0;
    let underYear = 0;
    let older = 0;

    for (const fileShortcuts of result.shortcuts) {
      if (fileShortcuts.shortcuts.length > 0) {
        shortcutFileCount++;
        for (const s of fileShortcuts.shortcuts) {
          shortcutTotal++;
          if (s.ageDays < 30) {
            underMonth++;
          } else if (s.ageDays < 365) {
            underYear++;
          } else {
            older++;
          }
        }
      }
    }

    io.stdout.write(
      "shortcut: " +
        shortcutFileCount +
        " files, " +
        shortcutTotal +
        " shortcuts (" +
        underMonth +
        " under 30 days, " +
        underYear +
        " under a year, " +
        older +
        " older)\n",
    );

    if (result.sonar !== undefined) {
      io.stdout.write(
        "sonar: " + result.sonar.kept + " of " + result.sonar.total + " open issues kept\n",
      );
    } else {
      io.stdout.write(sonarNote + "\n");
    }

    let rCount = 0;
    let sCount = 0;
    let qCount = 0;
    for (const item of result.items) {
      if (item.job === "ratchet") rCount++;
      else if (item.job === "shortcut") sCount++;
      else if (item.job === "sonar") qCount++;
    }

    const hours = Math.round((result.items.length * 25) / 6) / 10;
    io.stdout.write(
      "items: " +
        result.items.length +
        " (ratchet " +
        rCount +
        ", shortcut " +
        sCount +
        ", sonar " +
        qCount +
        "), about " +
        hours +
        " night hours at 25 minutes an item\n",
    );

    io.stdout.write("first items:\n");
    const firstItems = result.items.slice(0, 20);
    for (const item of firstItems) {
      let detail = "";
      if (item.job === "ratchet") {
        const parts: string[] = [];
        for (const [code, cnt] of Object.entries(item.strictErrors)) {
          parts.push(code + " x" + cnt);
        }
        detail = parts.join(", ");
      } else if (item.job === "shortcut") {
        detail = item.shortcuts.length + " shortcuts";
      } else if (item.job === "sonar") {
        detail = item.sonarIssues.length + " issues";
      }
      io.stdout.write("  " + item.id + "  " + detail + "\n");
    }

    if (parsed.values.json) {
      const outPath = path.resolve(parsed.values.json);
      fs.writeFileSync(outPath, JSON.stringify(result, null, 2) + "\n", "utf8");
      io.stdout.write("wrote " + outPath + "\n");
    }

    return 0;
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    io.stderr.write("strictly survey: " + message + "\n");
    return 1;
  }
}
