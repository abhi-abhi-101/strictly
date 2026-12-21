import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Writable } from "node:stream";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ratchetCheckCommand } from "../../src/commands/ratchet-check.js";
import { loadTypeScript } from "../../src/prove/load-ts.js";
import { run } from "../../src/cli.js";

class MockWritable extends Writable {
  output = "";
  _write(chunk: Buffer | string, _encoding: BufferEncoding, callback: (error?: Error | null) => void) {
    this.output += chunk.toString();
    callback();
  }
}

const TSCONFIG = JSON.stringify({ compilerOptions: { strict: false, noImplicitAny: false, strictNullChecks: false, target: "ES2022", module: "nodenext", moduleResolution: "nodenext", rootDir: "./src", outDir: "./dist", declaration: true, types: [], skipLibCheck: true }, include: ["src/**/*"] });

describe("ratchet-check command", { timeout: 60000 }, () => {
  let dir: string;
  let stdout: MockWritable;
  let stderr: MockWritable;
  const deps = { loadTypeScript: () => loadTypeScript(process.cwd()) };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-ratchet-"));
    stdout = new MockWritable();
    stderr = new MockWritable();
    fs.writeFileSync(path.join(dir, "tsconfig.json"), TSCONFIG);
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src/a.ts"), "export function f(x: number) { return x; }\n");
    fs.writeFileSync(path.join(dir, "src/b.ts"), "export function g(y) { return y; }\n");
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("passes when every listed file is strict-clean", async () => {
    fs.writeFileSync(path.join(dir, "strict-files.json"), '{"noImplicitAny": ["src/a.ts"], "strictNullChecks": []}');
    const code = await ratchetCheckCommand(["--repo-dir", dir], { stdout, stderr }, deps);
    expect(code).toBe(0);
    expect(stdout.output).toContain("noImplicitAny: 1 files, 0 errors");
    expect(stdout.output).toContain("ratchet-check: PASS");
  });

  it("fails and names a listed file that has errors", async () => {
    fs.writeFileSync(path.join(dir, "strict-files.json"), '{"noImplicitAny": ["src/a.ts", "src/b.ts"], "strictNullChecks": []}');
    const code = await ratchetCheckCommand(["--repo-dir", dir], { stdout, stderr }, deps);
    expect(code).toBe(1);
    expect(stdout.output).toContain("FAIL  noImplicitAny src/b.ts: 1 errors");
    expect(stdout.output).toContain("ratchet-check: FAIL");
  });

  it("has nothing to check without strict-files.json", async () => {
    const code = await ratchetCheckCommand(["--repo-dir", dir], { stdout, stderr }, deps);
    expect(code).toBe(0);
    expect(stdout.output).toContain("nothing to check");
  });

  it("fails when a listed file does not exist", async () => {
    fs.writeFileSync(path.join(dir, "strict-files.json"), '{"noImplicitAny": ["src/missing.ts"]}');
    const code = await ratchetCheckCommand(["--repo-dir", dir], { stdout, stderr }, deps);
    expect(code).toBe(1);
    expect(stdout.output).toContain("listed but missing");
  });

  it("fails when strict-files.json does not parse", async () => {
    fs.writeFileSync(path.join(dir, "strict-files.json"), "not json");
    const code = await ratchetCheckCommand(["--repo-dir", dir], { stdout, stderr }, deps);
    expect(code).toBe(1);
    expect(stderr.output).toContain("does not parse");
  });

  it("fails on an unknown flag in strict-files.json", async () => {
    fs.writeFileSync(path.join(dir, "strict-files.json"), '{"strictFunctionTypes": []}');
    const code = await ratchetCheckCommand(["--repo-dir", dir], { stdout, stderr }, deps);
    expect(code).toBe(1);
    expect(stderr.output).toContain("unknown flag strictFunctionTypes");
  });

  it("rejects an unknown argument with the usage text", async () => {
    const code = await ratchetCheckCommand(["--repo-dir", dir, "--bogus"], { stdout, stderr }, deps);
    expect(code).toBe(2);
    expect(stderr.output).toContain("Usage: strictly ratchet-check");
  });

  it("lists ratchet-check in the help", async () => {
    await run(["help"], stdout, stderr);
    expect(stdout.output).toContain("ratchet-check");
  });
});
