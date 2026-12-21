import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Writable } from "node:stream";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { surveyCommand } from "../../src/commands/survey.js";
import { loadTypeScript } from "../../src/prove/load-ts.js";

class MockWritable extends Writable {
  output = "";
  _write(chunk: Buffer | string, _encoding: BufferEncoding, callback: (error?: Error | null) => void) {
    this.output += chunk.toString();
    callback();
  }
}

describe("survey command", { timeout: 60000 }, () => {
  let root: string;
  let targetDir: string;
  let configPath: string;
  let stdout: MockWritable;
  let stderr: MockWritable;
  const deps = {
    loadTypeScript: () => loadTypeScript(process.cwd()),
    env: {},
    now: () => Date.now(),
  };

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-surveycmd-"));
    targetDir = path.join(root, "target");
    fs.mkdirSync(path.join(targetDir, "src"), { recursive: true });

    const tsconfig = {
      compilerOptions: {
        target: "ES2022",
        module: "nodenext",
        moduleResolution: "nodenext",
        rootDir: "./src",
        outDir: "./dist",
        strict: false,
        types: [],
        skipLibCheck: true,
      },
      include: ["src/**/*"],
    };

    fs.writeFileSync(path.join(targetDir, "tsconfig.json"), JSON.stringify(tsconfig, null, 2));
    fs.writeFileSync(path.join(targetDir, "src/util.ts"), "export function id(v) { return v; }\n");
    fs.writeFileSync(
      path.join(targetDir, "src/main.ts"),
      'import { id } from "./util.js";\nconst table = {};\nexport function read(k: string) { return table[k]; }\nexport const x = id(1) as number;\n',
    );
    fs.writeFileSync(path.join(targetDir, "src/opt.ts"), "export function len(s?: string) { return s.length; }\n");
    fs.writeFileSync(path.join(targetDir, "src/main.test.ts"), "export const t: any = 1;\n");

    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const execFileAsync = promisify(execFile);
    await execFileAsync("git", ["init", "-q"], { cwd: targetDir });
    await execFileAsync("git", ["config", "user.name", "Test User"], { cwd: targetDir });
    await execFileAsync("git", ["config", "user.email", "crew@example.com"], { cwd: targetDir });
    await execFileAsync("git", ["add", "."], { cwd: targetDir });
    await execFileAsync("git", ["commit", "-m", "init", "-q"], { cwd: targetDir });

    configPath = path.join(root, "strictly.config.json");
    const configData = {
      target: {
        repoDir: "target",
        githubRepo: "octo/target",
        buildTsconfig: "tsconfig.json",
      },
      git: {
        authorEmail: "crew@example.com",
      },
      sonar: {
        organization: "CHANGE_ME",
        projectKeyTarget: "CHANGE_ME",
        projectKeyCrew: "CHANGE_ME",
      },
    };
    fs.writeFileSync(configPath, JSON.stringify(configData, null, 2));

    stdout = new MockWritable();
    stderr = new MockWritable();
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("prints the counts and the items of a survey", async () => {
    const code = await surveyCommand(["--config", configPath], { stdout, stderr }, deps);
    expect(code).toBe(0);
    expect(stdout.output).toContain("ratchet noImplicitAny: 2 files, 2 errors");
    expect(stdout.output).toContain("ratchet strictNullChecks: 1 files, 1 errors");
    expect(stdout.output).toContain("shortcut: 1 files, 1 shortcuts (1 under 30 days, 0 under a year, 0 older)");
    expect(stdout.output).toContain("sonar: skipped");
    expect(stdout.output).toContain("items: 4 (ratchet 3, shortcut 1, sonar 0)");
    expect(stdout.output).toContain("  ratchet:noImplicitAny:src/util.ts  TS7006 x1");
  });

  it("surveys and writes json output when requested", async () => {
    const jsonOut = path.join(root, "out.json");
    const code = await surveyCommand(["--config", configPath, "--json", jsonOut], { stdout, stderr }, deps);
    expect(code).toBe(0);
    expect(fs.existsSync(jsonOut)).toBe(true);
    const parsed = JSON.parse(fs.readFileSync(jsonOut, "utf8"));
    expect(parsed.items).toHaveLength(4);
    expect(stdout.output).toContain("wrote ");
  });

  it("fails when strict-files.json does not parse", async () => {
    fs.writeFileSync(path.join(targetDir, "strict-files.json"), "not json");
    const code = await surveyCommand(["--config", configPath], { stdout, stderr }, deps);
    expect(code).toBe(1);
    expect(stderr.output).toContain("does not parse");
  });

  it("fails when config file is missing", async () => {
    const missing = path.join(root, "missing.json");
    const code = await surveyCommand(["--config", missing], { stdout, stderr }, deps);
    expect(code).toBe(1);
    expect(stderr.output.startsWith("strictly survey: ")).toBe(true);
  });

  it("returns parse error code on bogus arguments", async () => {
    const code = await surveyCommand(["--bogus"], { stdout, stderr }, deps);
    expect(code).toBe(2);
    expect(stderr.output).toContain("Usage: strictly survey");
  });
});
