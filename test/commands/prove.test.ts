import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Writable } from "node:stream";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { proveCommand } from "../../src/commands/prove.js";
import { git } from "../../src/git/worktree.js";
import { loadTypeScript } from "../../src/prove/load-ts.js";
import { run } from "../../src/cli.js";

class MockWritable extends Writable {
  output = "";
  _write(chunk: Buffer | string, _encoding: BufferEncoding, callback: (error?: Error | null) => void) {
    this.output += chunk.toString();
    callback();
  }
}

const ident = { GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" };
const TSCONFIG = JSON.stringify({ compilerOptions: { strict: false, noImplicitAny: false, strictNullChecks: false, target: "ES2022", module: "nodenext", moduleResolution: "nodenext", rootDir: "./src", outDir: "./dist", declaration: true, types: [], skipLibCheck: true }, include: ["src/**/*"] });
const FIXED = "function f(x: number) { return x; }\nexport function g(): number { return f(1); }\n";
const LISTED = '{"noImplicitAny": ["src/a.ts"], "strictNullChecks": []}';

describe("prove command", { timeout: 120000 }, () => {
  let tmp: string;
  let stdout: MockWritable;
  let stderr: MockWritable;
  const deps = { loadTypeScript: () => loadTypeScript(process.cwd()) };

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-provecmd-"));
    stdout = new MockWritable();
    stderr = new MockWritable();
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  async function makeRepo(headFiles: Record<string, string>): Promise<{ dir: string; base: string; head: string }> {
    const dir = path.join(tmp, "repo");
    fs.mkdirSync(dir);
    await git(dir, ["init", "-b", "main"]);
    fs.writeFileSync(path.join(dir, "tsconfig.json"), TSCONFIG);
    fs.writeFileSync(path.join(dir, "strict-files.json"), '{"noImplicitAny": [], "strictNullChecks": []}');
    fs.mkdirSync(path.join(dir, "src"));
    fs.writeFileSync(path.join(dir, "src/a.ts"), "function f(x) { return x; }\nexport function g(): number { return f(1); }\n");
    await git(dir, ["config", "user.email", "test@example.com"]);
    await git(dir, ["config", "user.name", "Test"]);
    await git(dir, ["add", "-A"]);
    await git(dir, ["commit", "-m", "base"], { env: ident });
    const base = (await git(dir, ["rev-parse", "HEAD"])).trim();

    for (const [file, content] of Object.entries(headFiles)) {
      const p = path.join(dir, file);
      if (!fs.existsSync(path.dirname(p))) fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, content);
    }
    await git(dir, ["add", "-A"]);
    await git(dir, ["commit", "-m", "head"], { env: ident });
    const head = (await git(dir, ["rev-parse", "HEAD"])).trim();
    return { dir, base, head };
  }

  it("proves a ratchet fix as tier A, writes the JSON and removes its worktrees", async () => {
    const { dir, base, head } = await makeRepo({ "src/a.ts": FIXED, "strict-files.json": LISTED });
    const jsonPath = path.join(tmp, "res.json");
    const code = await proveCommand(["--repo-dir", dir, "--base", base, "--head", head, "--json", jsonPath], { stdout, stderr }, deps);
    expect(code).toBe(0);
    expect(stdout.output).toContain("item: ratchet noImplicitAny src/a.ts");
    expect(stdout.output).toContain("tier: A");
    expect(JSON.parse(fs.readFileSync(jsonPath, "utf8")).result.tier).toBe("A");
    expect(fs.existsSync(path.join(dir, ".strictly/wt/prove-base"))).toBe(false);
    expect(fs.existsSync(path.join(dir, ".strictly/wt/prove-head"))).toBe(false);
  });

  it("runs the quick check on a ratchet fix", async () => {
    const { dir, base, head } = await makeRepo({ "src/a.ts": FIXED, "strict-files.json": LISTED });
    const code = await proveCommand(["--repo-dir", dir, "--base", base, "--head", head, "--quick"], { stdout, stderr }, deps);
    expect(code).toBe(0);
    expect(stdout.output).toContain("quick: ok");
  });

  it("exits 20 when the fix is blocked", async () => {
    const { dir, base, head } = await makeRepo({ "src/a.ts": "function f(x: any) { return x; }\nexport function g(): number { return f(1); }\n", "strict-files.json": LISTED });
    const code = await proveCommand(["--repo-dir", dir, "--base", base, "--head", head], { stdout, stderr }, deps);
    expect(code).toBe(20);
    expect(stdout.output).toContain("tier: BLOCKED");
  });

  it("fails when it cannot tell which file is the target", async () => {
    const { dir, base, head } = await makeRepo({ "src/a.ts": FIXED, "src/b.ts": "export const b = 1;\n" });
    const code = await proveCommand(["--repo-dir", dir, "--base", base, "--head", head], { stdout, stderr }, deps);
    expect(code).toBe(1);
    expect(stderr.output).toContain("cannot infer the target");
  });

  it("prints the usage when the base is missing", async () => {
    const code = await proveCommand(["--repo-dir", tmp, "--head", "HEAD"], { stdout, stderr }, deps);
    expect(code).toBe(2);
    expect(stderr.output).toContain("Usage: strictly prove");
  });

  it("lists prove in the help", async () => {
    await run(["help"], stdout, stderr);
    expect(stdout.output).toContain("prove --repo-dir");
  });
});
