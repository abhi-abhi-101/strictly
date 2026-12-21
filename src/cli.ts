#!/usr/bin/env node
import process from 'node:process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { version } from './version.js';
import type { Io } from './commands/io.js';
import { verifyRunCommand } from './commands/verify-run.js';
import { proveCommand } from './commands/prove.js';
import { ratchetCheckCommand } from './commands/ratchet-check.js';
import { surveyCommand } from './commands/survey.js';
import { fixCommand } from './commands/fix.js';
import { nightCommand } from './commands/night.js';
import { shiftCommand } from './commands/shift.js';
import { plugTestCommand } from './commands/plug-test.js';
import { reportCommand } from './commands/report.js';

const usage = `Usage: strictly <command>

Commands:
  version
  help
  verify-run <run-dir>
  prove --repo-dir <dir> --base <rev> --head <rev>
  ratchet-check [--repo-dir <dir>]
  survey [--config <file>] [--json <out>]
  fix <path> [--flag F] [--job J] [--keep]
  night [--config <file>] [--max-items <n>]
  shift [--config <file>] [--dry-run] [--local] [--max-items <n>]
  plug-test [--fake-tirion]
  report [--config <file>] [--night <yyyy-mm-dd>] [--no-post] [--template]
`;

export function isMain(metaUrl: string, argv1: string): boolean {
  try {
    return realpathSync(fileURLToPath(metaUrl)) === realpathSync(argv1);
  } catch {
    return false;
  }
}

const commands: Record<string, (args: string[], io: Io) => number | Promise<number>> = {
  "verify-run": verifyRunCommand,
  "prove": proveCommand,
  "ratchet-check": ratchetCheckCommand,
  "survey": surveyCommand,
  "fix": fixCommand,
  "night": nightCommand,
  "shift": shiftCommand,
  "plug-test": plugTestCommand,
  "report": reportCommand,
};

export async function run(args: string[], stdout: NodeJS.WritableStream, stderr: NodeJS.WritableStream): Promise<number> {
  const io = { stdout, stderr };
  const cmd = args[0];

  if (cmd === "--version" || cmd === "version") {
    stdout.write(`${version}\n`);
    return 0;
  }

  if (cmd === "help" || !cmd) {
    stdout.write(usage);
    return 0;
  }

  if (Object.hasOwn(commands, cmd)) {
    return await commands[cmd](args.slice(1), io);
  }

  stderr.write(`Unknown command: ${cmd}\n${usage}`);
  return 2;
}

if (isMain(import.meta.url, process.argv[1])) {
  run(process.argv.slice(2), process.stdout, process.stderr).then(
    (code) => {
      process.exitCode = code;
    },
    (e: unknown) => {
      process.stderr.write(`strictly: ${e instanceof Error ? e.message : String(e)}\n`);
      process.exitCode = 1;
    },
  );
}
