import { parseArgs } from "node:util";
import path from "node:path";
import fs from "node:fs";
import { parseStrictFiles, STRICT_FILES } from "../prove/scope.js";
import { projectDiagnostics } from "../prove/strict-check.js";
import { loadTypeScript, type TsModule } from "../prove/load-ts.js";
import type { Io } from "./io.js";

export type RatchetDeps = { loadTypeScript: (dir: string) => { ts: TsModule } };

const USAGE = "Usage: strictly ratchet-check [--repo-dir <dir>] [--tsconfig <file>]";

const DEFAULT_DEPS: RatchetDeps = { loadTypeScript };

export async function ratchetCheckCommand(args: string[], io: Io, deps: RatchetDeps = DEFAULT_DEPS): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      options: {
        "repo-dir": { type: "string" },
        "tsconfig": { type: "string" },
      },
      strict: true,
    });
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    io.stderr.write(message + "\n" + USAGE + "\n");
    return 2;
  }

  const { "repo-dir": repoDirRaw, tsconfig: tsconfigRaw } = parsed.values;
  const repoDir = path.resolve(repoDirRaw ?? ".");
  const tsconfig = tsconfigRaw ?? "tsconfig.json";

  const strictFilesPath = path.join(repoDir, STRICT_FILES);
  if (!fs.existsSync(strictFilesPath)) {
    io.stdout.write("ratchet-check: no strict-files.json, nothing to check\n");
    return 0;
  }

  try {
    const strictText = fs.readFileSync(strictFilesPath, "utf8");
    const parsedStrict = parseStrictFiles(strictText);
    if (parsedStrict === null) {
      io.stderr.write("ratchet-check: strict-files.json does not parse as an object of string lists\n");
      return 1;
    }

    for (const key of Object.keys(parsedStrict)) {
      if (key !== "noImplicitAny" && key !== "strictNullChecks") {
        io.stderr.write("ratchet-check: unknown flag " + key + " in strict-files.json\n");
        return 1;
      }
    }

    const { ts } = deps.loadTypeScript(repoDir);
    let failures = 0;

    for (const flag of ["noImplicitAny", "strictNullChecks"] as const) {
      const list = parsedStrict[flag];
      if (!list || list.length === 0) continue;

      const pd = projectDiagnostics(ts, repoDir, tsconfig, { [flag]: true });
      let errors = 0;

      for (const L of list) {
        if (!fs.existsSync(path.join(repoDir, L))) {
          io.stdout.write("FAIL  " + flag + " " + L + ": listed but missing\n");
          failures++;
        } else {
          const n = pd.counts[L] ?? 0;
          if (n > 0) {
            io.stdout.write("FAIL  " + flag + " " + L + ": " + n + " errors\n");
            const prefix = L + ":";
            const matchingMessages = pd.messages.filter((m) => m.startsWith(prefix)).slice(0, 20);
            for (const msg of matchingMessages) {
              io.stdout.write("  " + msg + "\n");
            }
            failures++;
            errors += n;
          }
        }
      }

      io.stdout.write(flag + ": " + list.length + " files, " + errors + " errors\n");
    }

    if (failures > 0) {
      io.stdout.write("ratchet-check: FAIL\n");
      return 1;
    } else {
      io.stdout.write("ratchet-check: PASS\n");
      return 0;
    }
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    io.stderr.write("strictly ratchet-check: " + message + "\n");
    return 1;
  }
}
