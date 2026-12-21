import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Writable } from "node:stream";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { reportCommand } from "../../src/commands/report.js";
import { saveQueue } from "../../src/crew/night.js";
import type { ReportPoster } from "../../src/report/publish.js";
import type { Io } from "../../src/commands/io.js";

describe("report command", { timeout: 60000 }, () => {
  let root: string;
  let stateDir: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-report-"));
    stateDir = path.join(root, "state");
    fs.mkdirSync(stateDir, { recursive: true });
    saveQueue(stateDir, {
      night: "2026-01-05",
      startedAt: "2026-01-05T15:30:00.000Z",
      baseSha: "b".repeat(40),
      items: [],
      skipped: [],
    });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function writeConfig(extra: Record<string, unknown>): string {
    const configPath = path.join(root, "strictly.config.json");
    const cfg = {
      target: { repoDir: "target", githubRepo: "o/r" },
      git: { authorEmail: "crew@example.com" },
      sonar: { organization: "CHANGE_ME", projectKeyTarget: "CHANGE_ME", projectKeyCrew: "CHANGE_ME" },
      ...extra,
    };
    fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2), "utf8");
    return configPath;
  }

  function io(): { io: Io; out: () => string; err: () => string } {
    let outData = "";
    let errData = "";
    const stdout = new Writable({
      write(chunk: Buffer | string, _encoding: BufferEncoding, callback: (error?: Error | null) => void) {
        outData += chunk.toString();
        callback();
      },
    });
    const stderr = new Writable({
      write(chunk: Buffer | string, _encoding: BufferEncoding, callback: (error?: Error | null) => void) {
        errData += chunk.toString();
        callback();
      },
    });
    return {
      io: { stdout, stderr },
      out: () => outData,
      err: () => errData,
    };
  }

  function fakeGitHub(): ReportPoster["github"] {
    return {
      findOrCreateIssue: async (marker: string, title: string) => ({
        issue: { number: 7, title, html_url: "https://github.test/issues/7", state: "open" },
        created: true,
      }),
      updateIssue: async (n: number) => ({
        number: n,
        title: "t",
        html_url: "https://github.test/issues/" + n,
        state: "open",
      }),
    };
  }

  function agentConfig(): string {
    const baseToml = '[ui]\ntheme = "plain"\n';
    const authToml = '[provider_profiles.google.authentication.primary]\nsource = "stored"\n';
    fs.writeFileSync(path.join(root, "base.toml"), baseToml, "utf8");
    fs.writeFileSync(path.join(root, "auth.toml"), authToml, "utf8");
    const scriptJson = JSON.stringify({ turns: [{ scenario: "ok", reply: "A quiet night." }] });
    fs.writeFileSync(path.join(root, "script.json"), scriptJson, "utf8");
    return writeConfig({
      report: { agent: true },
      tirion: {
        settingsBase: path.join(root, "base.toml"),
        authFrom: path.join(root, "auth.toml"),
      },
    });
  }

  it("writes the report without posting it", async () => {
    const cfgPath = writeConfig({});
    const streams = io();
    const code = await reportCommand(["--config", cfgPath, "--night", "2026-01-05", "--no-post"], streams.io, {
      env: {},
      now: () => new Date(),
    });
    expect(code).toBe(0);
    const reportPath = path.join(root, "runs", "2026-01-05", "report.md");
    expect(streams.out()).toContain("morning report: " + reportPath);
    expect(fs.existsSync(reportPath)).toBe(true);
    const content = fs.readFileSync(reportPath, "utf8");
    expect(content.startsWith("# Morning report: night of 2026-01-05")).toBe(true);
    expect(streams.out()).toContain("the Reporter agent is off");
  });

  it("posts the report as the night's issue", async () => {
    const cfgPath = writeConfig({});
    const streams = io();
    const code = await reportCommand(["--config", cfgPath, "--night", "2026-01-05"], streams.io, {
      env: { GITHUB_TOKEN: "fake-" + "token" },
      now: () => new Date(),
      github: () => fakeGitHub(),
    });
    expect(code).toBe(0);
    expect(streams.out()).toContain("issue: https://github.test/issues/7");
  });

  it("refuses to post without a token", async () => {
    const cfgPath = writeConfig({});
    const streams = io();
    const code = await reportCommand(["--config", cfgPath, "--night", "2026-01-05"], streams.io, {
      env: {},
      now: () => new Date(),
    });
    expect(code).toBe(1);
    expect(streams.err()).toContain("GITHUB_TOKEN is not set");
  });

  it("rejects a night that is not a date", async () => {
    const cfgPath = writeConfig({});
    const streams = io();
    const code = await reportCommand(["--config", cfgPath, "--night", "yesterday"], streams.io, {
      env: {},
      now: () => new Date(),
    });
    expect(code).toBe(2);
    expect(streams.err()).toContain("Usage: strictly report");
  });

  it("rejects an unknown flag", async () => {
    const streams = io();
    const code = await reportCommand(["--bogus"], streams.io, { env: {}, now: () => new Date() });
    expect(code).toBe(2);
    expect(streams.err()).toContain("Usage: strictly report");
  });

  it("lets the Reporter agent write the paragraph when the config turns it on", async () => {
    const cfgPath = agentConfig();

    const streams = io();
    const code = await reportCommand(
      ["--config", cfgPath, "--night", "2026-01-05", "--no-post"],
      streams.io,
      {
        env: {},
        now: () => new Date(),
        tirionCommand: process.execPath,
        tirionArgs: [path.resolve("test/fake-tirion.ts"), "--fake-script", path.join(root, "script.json")],
      },
    );
    expect(code).toBe(0);
    expect(streams.out()).toContain("the Reporter agent wrote the paragraph");
    const reportPath = path.join(root, "runs", "2026-01-05", "report.md");
    const content = fs.readFileSync(reportPath, "utf8");
    expect(content).toContain("A quiet night.");
  });

  it("falls back to the template when the Reporter cannot start", async () => {
    const cfgPath = writeConfig({
      report: { agent: true },
      tirion: {
        authFrom: path.join(root, "missing.toml"),
      },
    });

    const streams = io();
    const code = await reportCommand(["--config", cfgPath, "--night", "2026-01-05", "--no-post"], streams.io, {
      env: {},
      now: () => new Date(),
    });
    expect(code).toBe(0);
    expect(streams.out()).toContain("the Reporter agent cannot start");
  });

  it("keeps the template when asked to", async () => {
    const cfgPath = agentConfig();

    const streams = io();
    const code = await reportCommand(
      ["--config", cfgPath, "--night", "2026-01-05", "--no-post", "--template"],
      streams.io,
      {
        env: {},
        now: () => new Date(),
        tirionCommand: process.execPath,
        tirionArgs: [path.resolve("test/fake-tirion.ts"), "--fake-script", path.join(root, "script.json")],
      },
    );
    expect(code).toBe(0);
    expect(streams.out()).toContain("the Reporter agent is off");
    expect(fs.existsSync(path.join(root, "script.json.count"))).toBe(false);
  });
});
