import { parseArgs } from "node:util";
import type { Io } from "./io.js";
import { verifyRun, formatReport } from "../log/verify-run.js";

export function verifyRunCommand(args: string[], io: Io): number {
  const usage = "Usage: strictly verify-run <run-dir> [--untouched-hours N] [--max-gap-minutes N]";
  
  let parsed;
  try {
    parsed = parseArgs({
      args,
      options: {
        "untouched-hours": { type: "string" },
        "max-gap-minutes": { type: "string" },
      },
      allowPositionals: true,
      strict: true,
    });
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    io.stderr.write(`${message}\n${usage}\n`);
    return 2;
  }

  if (parsed.positionals.length !== 1) {
    io.stderr.write(`${usage}\n`);
    return 2;
  }

  const runDir = parsed.positionals[0];
  const options: { untouchedHours?: number; maxGapMinutes?: number } = {};

  if (parsed.values["untouched-hours"] !== undefined) {
    const val = Number(parsed.values["untouched-hours"]);
    if (!Number.isFinite(val) || val <= 0) {
      io.stderr.write("Error: --untouched-hours must be a finite number above 0\n");
      return 2;
    }
    options.untouchedHours = val;
  }

  if (parsed.values["max-gap-minutes"] !== undefined) {
    const val = Number(parsed.values["max-gap-minutes"]);
    if (!Number.isFinite(val) || val <= 0) {
      io.stderr.write("Error: --max-gap-minutes must be a finite number above 0\n");
      return 2;
    }
    options.maxGapMinutes = val;
  }

  const report = verifyRun(runDir, options);
  io.stdout.write(formatReport(report) + "\n");
  return report.pass ? 0 : 1;
}
