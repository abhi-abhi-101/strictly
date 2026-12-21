import { describe, it, beforeEach, afterEach, expect } from "vitest";
import * as path from "node:path";
import * as fs from "node:fs";
import * as os from "node:os";
import { Writable } from "node:stream";
import { isLocalPath, shiftCommand, sonarSetup } from "../../src/commands/shift.js";
import { parseConfig } from "../../src/config.js";
import type { ShiftCommandDeps } from "../../src/commands/shift.js";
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

describe("strictly shift", { timeout: 120000 }, () => {
  let root: string;
  let stdout: MockWritable;
  let stderr: MockWritable;
  let io: Io;
  let cfg: string[];

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-shift-"));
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
    fs.writeFileSync(path.join(targetDir, "src", "more.ts"), "export function more(x) { return x; }\n");
    fs.writeFileSync(path.join(targetDir, "src", "clean.ts"), "export const c = 1;\n");
    fs.writeFileSync(path.join(targetDir, "strict-files.json"), "{\"noImplicitAny\": [], \"strictNullChecks\": []}\n");

    await git(targetDir, ["add", "."]);
    await git(targetDir, ["commit", "-q", "-m", "init"]);

    const remoteDir = path.join(root, "remote.git");
    await git(root, ["init", "-q", "--bare", remoteDir]);
    await git(targetDir, ["remote", "add", "origin", remoteDir]);
    await git(targetDir, ["push", "-q", "origin", "HEAD:refs/heads/main"]);

    fs.writeFileSync(path.join(root, "strictly.config.json"), JSON.stringify({
      target: {
        repoDir: "target",
        githubRepo: "octo/target",
        baseBranch: "main",
        buildTsconfig: "tsconfig.json"
      },
      git: { authorEmail: "crew@example.com" },
      sonar: { organization: "CHANGE_ME", projectKeyTarget: "CHANGE_ME", projectKeyCrew: "CHANGE_ME" },
      ratchet: { flags: ["noImplicitAny"] },
      limits: { maxModelRequestsPerNight: 50 },
      tirion: { settingsBase: "night.toml", authFrom: path.join(root, "auth.toml"), command: "node" }
    }, null, 2));

    stdout = new MockWritable();
    stderr = new MockWritable();
    io = { stdout, stderr };
    cfg = ["--config", path.join(root, "strictly.config.json")];
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function deps(env: NodeJS.ProcessEnv): ShiftCommandDeps {
    return {
      loadTypeScript: () => loadTypeScript(process.cwd()),
      env,
      now: () => new Date(),
      sleep: () => Promise.resolve()
    };
  }

  it("shows the night's queue without changing anything with --dry-run", async () => {
    const code = await shiftCommand([...cfg, "--dry-run"], io, deps({}));
    expect(code).toBe(0);
    expect(stdout.data).toContain("queue of 2, 0 set aside");
    expect(stdout.data).toContain("  ratchet:noImplicitAny:src/more.ts");
    expect(stdout.data).toContain("  ratchet:noImplicitAny:src/util.ts");
    expect(fs.existsSync(path.join(root, "target", ".strictly", "wt", "dry-run"))).toBe(false);
    expect(fs.existsSync(path.join(root, "state"))).toBe(false);
  });

  it("caps the queue with --max-items", async () => {
    const code = await shiftCommand([...cfg, "--dry-run", "--max-items", "1"], io, deps({}));
    expect(code).toBe(0);
    expect(stdout.data).toContain("queue of 1");
  });

  it("refuses a real night without a GitHub token", async () => {
    const code = await shiftCommand(cfg, io, deps({}));
    expect(code).toBe(1);
    expect(stderr.data).toContain("GITHUB_TOKEN is not set");
    expect(fs.existsSync(path.join(root, "target", ".strictly", "wt", "night-base"))).toBe(false);
  });

  it("rejects an unknown flag and a bad item count", async () => {
    const c1 = await shiftCommand(["--bogus"], io, deps({}));
    expect(c1).toBe(2);

    const c2 = await shiftCommand([...cfg, "--max-items", "0"], io, deps({}));
    expect(c2).toBe(2);
    expect(stderr.data).toContain("Usage: strictly shift");
    expect(stderr.data).toContain("[--local]");
  });

  it("reports a config error", async () => {
    const code = await shiftCommand(["--config", path.join(root, "nonexistent.json")], io, deps({}));
    expect(code).toBe(1);
    expect(stderr.data.startsWith("strictly shift: ")).toBe(true);
  });

  it("tells a local path from a remote URL", () => {
    expect(isLocalPath("/tmp/remote.git")).toBe(true);
    expect(isLocalPath("../remote.git")).toBe(true);
    expect(isLocalPath("file:///tmp/remote.git")).toBe(true);
    expect(isLocalPath("https://github.com/octo/target.git")).toBe(false);
    expect(isLocalPath("git@github.com:octo/target.git")).toBe(false);
    expect(isLocalPath("github.com:octo/target.git")).toBe(false);
  });

  it("keeps the SonarQube gate when the SonarQube lane is off", () => {
    const config = parseConfig({
      target: { repoDir: "target", githubRepo: "octo/target" },
      jobs: { sonar: { enabled: false } },
      git: { authorEmail: "crew@example.com" },
      sonar: { organization: "octo", projectKeyTarget: "octo_target", projectKeyCrew: "octo_crew" },
    });
    expect(sonarSetup(config, { SONAR_TOKEN: "fake-" + "token" })?.projectKey).toBe("octo_target");
    expect(sonarSetup(config, {})).toBeUndefined();
  });

  it("refuses a local night when the origin is on GitHub", async () => {
    await git(path.join(root, "target"), ["remote", "set-url", "origin", "git@github.com:octo/target.git"]);
    const code = await shiftCommand([...cfg, "--local"], io, deps({}));
    expect(code).toBe(1);
    expect(stderr.data).toContain("--local needs a target whose origin is a folder on this machine");
    expect(fs.existsSync(path.join(root, "target", ".strictly", "wt", "night-base"))).toBe(false);
  });
});
