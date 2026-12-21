import { describe, it, expect } from 'vitest';
import { run, isMain } from '../src/cli.js';
import { version } from '../src/version.js';
import pkg from '../package.json';
import { mkdtempSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

describe('CLI', () => {
  describe('isMain', () => {
    it('returns true when argv1 is this module own file path', () => {
      const self = pathToFileURL(join(process.cwd(), 'src/cli.ts')).href;
      expect(isMain(self, join(process.cwd(), 'src/cli.ts'))).toBe(true);
    });

    it('returns true when argv1 is a symlink to that file', () => {
      const tmp = mkdtempSync(join(tmpdir(), 'strictly-'));
      const link = join(tmp, 'link.ts');
      const target = join(process.cwd(), 'src/cli.ts');
      symlinkSync(target, link);
      
      const self = pathToFileURL(target).href;
      try {
        expect(isMain(self, link)).toBe(true);
      } finally {
        rmSync(tmp, { recursive: true });
      }
    });

    it('returns false for a different file', () => {
      const self = pathToFileURL(join(process.cwd(), 'src/cli.ts')).href;
      expect(isMain(self, join(process.cwd(), 'src/version.ts'))).toBe(false);
    });

    it('returns false when argv1 does not exist', () => {
      const self = pathToFileURL(join(process.cwd(), 'src/cli.ts')).href;
      expect(isMain(self, join(process.cwd(), 'non-existent.ts'))).toBe(false);
    });
  });

  it('should return version', () => {
    let output = '';
    const stdout = { write: (s: string) => { output += s; return true; } } as NodeJS.WritableStream;
    expect(run(['--version'], stdout, {} as NodeJS.WritableStream)).toBe(0);
    expect(output).toBe(`${version}\n`);
    expect(version).toBe(pkg.version);
  });

  it('should show help', () => {
    let output = '';
    const stdout = { write: (s: string) => { output += s; return true; } } as NodeJS.WritableStream;
    expect(run(['help'], stdout, {} as NodeJS.WritableStream)).toBe(0);
    expect(output).toContain('Usage:');
  });

  it('should handle unknown command', () => {
    let error = '';
    const stderr = { write: (s: string) => { error += s; return true; } } as NodeJS.WritableStream;
    expect(run(['foo'], {} as NodeJS.WritableStream, stderr)).toBe(2);
    expect(error).toContain('Unknown command');
  });
});
