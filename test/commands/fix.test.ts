import { describe, it, beforeEach, afterEach, expect } from "vitest";
import * as path from "node:path";
import * as fs from "node:fs";
import * as os from "node:os";
import { Writable } from "node:stream";
import { fixCommand, type FixDeps } from "../../src/commands/fix.js";
import type { Io } from "../../src/commands/io.js";
import { loadTypeScript } from "../../src/prove/load-ts.js";
import { git } from "../../src/git/worktree.js";

class MockWritable extends Writable {
  data = "";
  override _write(chunk: Buffer | Uint8Array | string, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    this.data += chunk.toString();
    callback();
  }
}

describe("strictly fix", { timeout: 120000 }, () => {
  let root: string;
  let stdout: MockWritable;
  let stderr: MockWritable;
  let io: Io;
  let cfg: string[];

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-fix-"));
    const targetDir = path.join(root, "target");
    fs.mkdirSync(path.join(targetDir, "src"), { recursive: true });

    await git(targetDir, ["init", "-q"]);
    await git(targetDir, ["config", "user.name", "t"]);
    await git(targetDir, ["config", "user.email", "t@example.com"]);

    fs.writeFileSync(path.join(targetDir, "tsconfig.json"), JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "nodenext",
        moduleResolution: "nodenext",
        rootDir: "./src",
        outDir: "./dist",
        strict: false,
        types: [],
        skipLibCheck: true
      },
      include: ["src/**/*"]
    }, null, 2));

    fs.writeFileSync(path.join(targetDir, "src", "util.ts"), "export function id(v) { return v; }\n");
    fs.writeFileSync(path.join(targetDir, "src", "clean.ts"), "export const c = 1;\n");
    fs.writeFileSync(path.join(targetDir, "strict-files.json"), "{\"noImplicitAny\": [], \"strictNullChecks\": []}\n");

    await git(targetDir, ["add", "."]);
    await git(targetDir, ["commit", "-q", "-m", "init"]);

    fs.writeFileSync(path.join(root, "strictly.config.json"), JSON.stringify({
      target: {
        repoDir: "target",
        githubRepo: "octo/target",
        buildTsconfig: "tsconfig.json"
      },
      git: { authorEmail: "crew@example.com" },
      sonar: { organization: "o", projectKeyTarget: "t", projectKeyCrew: "c" },
      ratchet: { flags: ["noImplicitAny"] },
      tirion: { settingsBase: "night.toml", authFrom: path.join(root, "auth.toml"), command: "node", firstTurnRequests: 10, repairTurnRequests: 10 }
    }, null, 2));

    fs.writeFileSync(path.join(root, "night.toml"), "schema_version = 1\n");
    fs.writeFileSync(path.join(root, "auth.toml"), "[provider_profiles.google.authentication.primary]\nsource = \"stored\"\n");

    stdout = new MockWritable();
    stderr = new MockWritable();
    io = { stdout, stderr };
    cfg = ["--config", path.join(root, "strictly.config.json")];
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function script(turns: { scenario: string; writes?: Record<string, string> }[]): string {
    const p = path.join(root, "script.json");
    fs.writeFileSync(p, JSON.stringify({ turns }, null, 2));
    return p;
  }

  function deps(scriptPath: string): FixDeps {
    return {
      loadTypeScript: () => loadTypeScript(process.cwd()),
      tirionCommand: process.execPath,
      tirionArgs: [path.resolve("test/fake-tirion.ts"), "--fake-script", scriptPath],
      graceSec: 5,
      now: () => Date.now(),
    };
  }

  it("proves a typed parameter as tier A and removes the worktree", async () => {
    const s = script([{
      scenario: "ok",
      writes: {
        "src/util.ts": "export function id(v: number) { return v; }\n",
        "strict-files.json": "{\"noImplicitAny\": [\"src/util.ts\"], \"strictNullChecks\": []}\n"
      }
    }]);
    const outJsonPath = path.join(root, "out.json");
    const code = await fixCommand(["src/util.ts", ...cfg, "--json", outJsonPath], io, deps(s));
    expect(code).toBe(0);
    expect(stdout.data).toContain("item: ratchet:noImplicitAny:src/util.ts");
    expect(stdout.data).toContain("round 0 first: ok");
    expect(stdout.data).toContain("result: tier A");
    expect(stdout.data).toContain("session sess_fake0001");
    expect(JSON.parse(fs.readFileSync(outJsonPath, "utf8"))).toMatchObject({ result: { status: "proved" } });
    expect(fs.existsSync(path.join(root, "target", ".strictly", "wt", "fix-item"))).toBe(false);
  });

  it("blocks an added any, then repairs it in the same session", async () => {
    const s = script([
      {
        scenario: "ok",
        writes: {
          "src/util.ts": "export function id(v: any) { return v; }\n"
        }
      },
      {
        scenario: "ok",
        writes: {
          "src/util.ts": "export function id(v: number) { return v; }\n",
          "strict-files.json": "{\"noImplicitAny\": [\"src/util.ts\"], \"strictNullChecks\": []}\n"
        }
      }
    ]);
    const code = await fixCommand(["src/util.ts", ...cfg], io, deps(s));
    expect(code).toBe(0);
    expect(stdout.data).toContain("tier BLOCKED");
    expect(stdout.data).toContain("round 1 repair: ok");
  });

  it("reports nothing to fix for a file without errors", async () => {
    const s = script([{ scenario: "ok" }]);
    const code = await fixCommand(["src/clean.ts", ...cfg], io, deps(s));
    expect(code).toBe(0);
    expect(stdout.data).toContain("nothing to fix");
  });

  it("stops with exit code 40 when the provider refuses the key", async () => {
    const s = script([{ scenario: "key" }]);
    const code = await fixCommand(["src/util.ts", ...cfg], io, deps(s));
    expect(code).toBe(40);
    expect(stdout.data).toContain("Tirion stopped: config_error");
  });

  it("rejects a missing path, an unknown job and too many rounds", async () => {
    const s = script([{ scenario: "ok" }]);
    let code = await fixCommand([], io, deps(s));
    expect(code).toBe(2);
    code = await fixCommand(["src/util.ts", "--job", "sonar", ...cfg], io, deps(s));
    expect(code).toBe(2);
    code = await fixCommand(["src/util.ts", "--rounds", "9", ...cfg], io, deps(s));
    expect(code).toBe(2);
    expect(stderr.data).toContain("Usage: strictly fix");
  });

  it("keeps the worktree with --keep", async () => {
    const s = script([{
      scenario: "ok",
      writes: {
        "src/util.ts": "export function id(v: number) { return v; }\n",
        "strict-files.json": "{\"noImplicitAny\": [\"src/util.ts\"], \"strictNullChecks\": []}\n"
      }
    }]);
    const code = await fixCommand(["src/util.ts", ...cfg, "--keep"], io, deps(s));
    expect(code).toBe(0);
    expect(stdout.data).toContain("worktree kept: ");
    expect(fs.existsSync(path.join(root, "target", ".strictly", "wt", "fix-item"))).toBe(true);
  });
});
