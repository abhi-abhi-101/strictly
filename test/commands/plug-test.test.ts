import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { git } from '../../src/git/worktree.js';
import type { Io } from '../../src/commands/io.js';
import { FAKE_SCRIPT, preparePlugRun, plugTestCommand } from '../../src/commands/plug-test.js';

class StringWritable extends Writable {
  value = '';
  override _write(chunk: Buffer | Uint8Array | string, encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    this.value += chunk.toString();
    callback();
  }
}

describe('plug test', { timeout: 60000 }, () => {
  let repoRoot: string;
  let io: Io;
  let stdout: StringWritable;
  let stderr: StringWritable;

  beforeEach(() => {
    repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'strictly-plug-'));
    fs.cpSync(path.resolve('examples'), path.join(repoRoot, 'examples'), { recursive: true });
    stdout = new StringWritable();
    stderr = new StringWritable();
    io = { stdout, stderr };
  });

  afterEach(() => {
    fs.rmSync(repoRoot, { recursive: true, force: true });
  });

  it('prepares a target with a local remote and a config that runs the fake Tirion', async () => {
    const run = await preparePlugRun(repoRoot, new Date('2026-01-05T16:00:00.000Z'), true);
    expect(run.night).toBe('2026-01-05');
    const branch = await git(run.target, ['rev-parse', '--abbrev-ref', 'HEAD']);
    expect(branch).toBe('main');
    const remoteUrl = await git(run.target, ['remote', 'get-url', 'origin']);
    expect(remoteUrl).toBe(path.join(run.root, 'remote.git'));
    const configData = JSON.parse(fs.readFileSync(run.config, 'utf8'));
    expect(configData).toMatchObject({
      tirion: {
        command: path.join(run.root, 'fake-tirion.sh')
      }
    });
    const fakeShText = fs.readFileSync(path.join(run.root, 'fake-tirion.sh'), 'utf8');
    expect(fakeShText.startsWith('#!/bin/sh')).toBe(true);
    const scriptData = JSON.parse(fs.readFileSync(path.join(run.root, 'script.json'), 'utf8'));
    expect(scriptData).toEqual(FAKE_SCRIPT);
    fs.rmSync(run.root, { recursive: true, force: true });
  });

  it('uses the real Tirion command without --fake-tirion', async () => {
    const run = await preparePlugRun(repoRoot, new Date('2026-01-05T16:00:00.000Z'), false);
    const configData = JSON.parse(fs.readFileSync(run.config, 'utf8'));
    expect(configData).toMatchObject({
      tirion: {
        command: 'tirion'
      }
    });
    expect(fs.existsSync(path.join(run.root, 'fake-tirion.sh'))).toBe(false);
    fs.rmSync(run.root, { recursive: true, force: true });
  });

  it('rejects an unknown flag', async () => {
    const code = await plugTestCommand(['--bogus'], io, repoRoot);
    expect(code).toBe(2);
    expect(stderr.value).toContain('Usage: strictly plug-test');
  });
});
