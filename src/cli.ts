#!/usr/bin/env node
import { parseArgs } from 'node:util';
import process from 'node:process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { version } from './version.js';

const usage = `Usage: strictly [command]

Commands:
  --version  Show version
  help       Show this help
`;

export function isMain(metaUrl: string, argv1: string): boolean {
  try {
    return realpathSync(fileURLToPath(metaUrl)) === realpathSync(argv1);
  } catch {
    return false;
  }
}

export function run(args: string[], stdout: NodeJS.WritableStream, stderr: NodeJS.WritableStream): number {
  const { values, positionals } = parseArgs({
    args,
    options: {
      version: { type: 'boolean' }
    },
    allowPositionals: true
  });

  if (values.version) {
    stdout.write(`${version}\n`);
    return 0;
  }

  const command = positionals[0];
  if (!command || command === 'help') {
    stdout.write(usage);
    return 0;
  }

  stderr.write(`Unknown command: ${command}\n`);
  return 2;
}

if (isMain(import.meta.url, process.argv[1])) {
  process.exit(run(process.argv.slice(2), process.stdout, process.stderr));
}
