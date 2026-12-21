import { describe, it, beforeEach, afterEach, expect } from "vitest";
import * as path from "node:path";
import * as fs from "node:fs";
import * as os from "node:os";
import { Writable } from "node:stream";
import { shiftCommand } from "../../src/commands/shift.js";
import type { ShiftCommandDeps } from "../../src/commands/shift.js";
import type { Io } from "../../src/commands/io.js";
import { loadTypeScript } from "../../src/prove/load-ts.js";
import { git } from "../../src/git/worktree.js";
import { nightId } from "../../src/util/time.js";
import { readForge } from "../../src/crew/local-forge.js";
import { loadQueue } from "../../src/crew/night.js";
import type { GateSetup } from "../../src/crew/gate-deps.js";
import type { PullRequest, CheckRun } from "../../src/github/client.js";

class MockWritable extends Writable {
  data = "";
  override _write(chunk: Buffer | Uint8Array | string, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    this.data += chunk.toString();
    callback();
  }
}

type FakeGitHub = GateSetup["github"] & {
  prs: PullRequest[];
  created: { title: string; head: string; base: string; body: string }[];
  labels: { n: number; labels: string[] }[];
  comments: { n: number; marker: string; body: string }[];
  merges: number[];
};

describe("a night of the crew", { timeout: 180000 }, () => {
  let root: string;
  let stdout: MockWritable;
  let stderr: MockWritable;
  let io: Io;
  let cfg: string[];

  const typed = {
    "src/util.ts": "export function id(v: number) { return v; }\n",
    "strict-files.json": "{\"noImplicitAny\": [\"src/util.ts\"], \"strictNullChecks\": []}\n"
  };

  function script(turns: { scenario: string; writes?: Record<string, string> }[]): string {
    const p = path.join(root, "script.json");
    fs.writeFileSync(p, JSON.stringify({ turns }, null, 2));
    return p;
  }

  function fakeGitHub(): FakeGitHub {
    const prs: PullRequest[] = [];
    const created: { title: string; head: string; base: string; body: string }[] = [];
    const labels: { n: number; labels: string[] }[] = [];
    const comments: { n: number; marker: string; body: string }[] = [];
    const merges: number[] = [];

    return {
      prs,
      created,
      labels,
      comments,
      merges,
      findPrByHead: async (headRef: string) => {
        return prs.find(p => p.head.ref === headRef);
      },
      createPr: async (input) => {
        created.push(input);
        const number = 100 + prs.length;
        const pr: PullRequest = {
          number,
          state: "open",
          title: input.title,
          html_url: "https://github.test/pull/" + number,
          head: { ref: input.head, sha: "0".repeat(40) },
          base: { ref: input.base }
        };
        prs.push(pr);
        return pr;
      },
      updateIssue: async (n) => {
        return { number: n, title: "t", html_url: "u", state: "open" };
      },
      addLabels: async (n, l) => {
        labels.push({ n, labels: l });
      },
      listCheckRuns: async (sha) => {
        const runs: CheckRun[] = ["build-test", "strictly-ratchet", "strictly-proof"].map(name => ({
          name,
          status: "completed",
          conclusion: "success",
          head_sha: sha
        }));
        return runs;
      },
      getPr: async (n) => {
        const pr = prs.find(p => p.number === n);
        if (!pr) {
          throw new Error("no pull request " + n);
        }
        return pr;
      },
      mergePr: async (n) => {
        merges.push(n);
        return { ok: true, sha: "m".repeat(40) };
      },
      upsertComment: async (n, marker, body) => {
        comments.push({ n, marker, body });
        return { id: comments.length, created: true };
      },
      findOrCreateIssue: async (titleMarker, title) => {
        return {
          issue: { number: 900, title, html_url: "https://github.test/issues/900", state: "open" },
          created: true
        };
      }
    };
  }

  function deps(scriptPath: string, github: FakeGitHub): ShiftCommandDeps {
    return {
      loadTypeScript: () => loadTypeScript(process.cwd()),
      env: { GITHUB_TOKEN: "fake-" + "token" },
      now: () => new Date(),
      sleep: () => Promise.resolve(),
      github: () => github,
      tirionCommand: process.execPath,
      tirionArgs: [path.resolve("test/fake-tirion.ts"), "--fake-script", scriptPath],
      graceSec: 5,
      pollMs: 1
    };
  }

  function eventTypes(): string[] {
    const logPath = path.join(root, "runs", nightId(new Date()), "events.jsonl");
    const content = fs.readFileSync(logPath, "utf8");
    const lines = content.split("\n").filter(l => l.trim().length > 0);
    const types: string[] = [];
    for (const line of lines) {
      const parsed: unknown = JSON.parse(line);
      if (parsed !== null && typeof parsed === "object" && "type" in parsed && typeof parsed.type === "string") {
        types.push(parsed.type);
      }
    }
    return types;
  }

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-shift-night-"));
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
      limits: { maxModelRequestsPerNight: 50, paceSecondsBetweenItems: 0 },
      tirion: { settingsBase: "night.toml", authFrom: path.join(root, "auth.toml"), command: "node" }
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

  it("opens a pull request for a proved fix and hands it to a person while SonarQube is not set up", async () => {
    const github = fakeGitHub();
    const scriptPath = script([{ scenario: "ok", writes: typed }]);
    const code = await shiftCommand(cfg, io, deps(scriptPath, github));
    expect(stderr.data).toBe("");
    expect(code).toBe(0);
    expect(stdout.data).toContain("1 for a person");
    expect(github.created.length).toBe(1);
    expect(github.created[0].title).toBe("strictly(ratchet): src/util.ts");
    expect(github.created[0].base).toBe("main");
    expect(github.created[0].body).toContain("Tier A:");
    expect(github.labels.some(l => l.labels.includes("needs-human"))).toBe(true);
    expect(github.comments.some(c => c.marker === "<!-- strictly:gate -->")).toBe(true);
    expect(github.merges.length).toBe(0);

    const remoteLs = await git(root, ["ls-remote", path.join(root, "remote.git")]);
    expect(remoteLs).toContain("refs/heads/" + github.created[0].head);

    const types = eventTypes();
    expect(types).toContain("night.start");
    expect(types).toContain("step.start");
    expect(types).toContain("tirion.session");
    expect(types).toContain("handoff");
    expect(types).toContain("pr.opened");
    expect(types).toContain("checks.result");
    expect(types).toContain("promotion.decision");
    expect(types).toContain("item.done");
    expect(types).toContain("report.sent");
    expect(types).toContain("night.end");

    const reportPath = path.join(root, "runs", nightId(new Date()), "report.md");
    const reportContent = fs.readFileSync(reportPath, "utf8");
    expect(reportContent).toContain("- ratchet:noImplicitAny:src/util.ts: needs_human");

    expect(fs.existsSync(path.join(root, "target", ".strictly", "wt", "night-item"))).toBe(false);
  });

  it("repeats no finished work when the same night runs again", async () => {
    const github = fakeGitHub();
    const scriptPath = script([{ scenario: "ok", writes: typed }]);
    const d = deps(scriptPath, github);
    const code1 = await shiftCommand(cfg, io, d);
    expect(code1).toBe(0);

    const code2 = await shiftCommand(cfg, io, d);
    expect(code2).toBe(0);
    expect(github.created.length).toBe(1);
    const countContent = fs.readFileSync(scriptPath + ".count", "utf8");
    expect(countContent.trim()).toBe("1");
  });

  it("leaves out a file whose pull request from an earlier night is still open", async () => {
    const github = fakeGitHub();
    const scriptPath = script([{ scenario: "ok", writes: typed }]);
    const d = deps(scriptPath, github);
    expect(await shiftCommand(cfg, io, d)).toBe(0);

    const nextDay = (): Date => new Date(Date.now() + 24 * 3600000);
    expect(await shiftCommand(cfg, io, { ...d, now: nextDay })).toBe(0);
    expect(github.created.length).toBe(1);
    expect(fs.readFileSync(scriptPath + ".count", "utf8").trim()).toBe("1");
    expect(loadQueue(path.join(root, "state"), nightId(nextDay()))?.items).toEqual([]);
  });

  it("skips the item when every model has reached its daily limit", async () => {
    const github = fakeGitHub();
    const scriptPath = script([{ scenario: "ratelimit" }]);
    const code = await shiftCommand(cfg, io, deps(scriptPath, github));
    expect(code).toBe(0);
    expect(stdout.data).toContain("1 skipped");
    expect(github.created.length).toBe(0);
    const reportPath = path.join(root, "runs", nightId(new Date()), "report.md");
    const reportContent = fs.readFileSync(reportPath, "utf8");
    expect(reportContent).toContain("skipped (Tirion stopped: rate_limited (daily limit))");
  });

  it("runs a local night with no tokens and keeps the pull request in the state folder", async () => {
    const github = fakeGitHub();
    const scriptPath = script([{ scenario: "ok", writes: typed }]);
    const code = await shiftCommand([...cfg, "--local"], io, { ...deps(scriptPath, github), env: {} });
    expect(stderr.data).toBe("");
    expect(code).toBe(0);
    expect(stdout.data).toContain("1 for a person");
    expect(github.created.length).toBe(0);
    const forge = readForge(path.join(root, "state", "local-forge.json"));
    expect(forge.prs.length).toBe(1);
    expect(forge.prs[0].title).toBe("strictly(ratchet): src/util.ts");
    expect(forge.prs[0].html_url).toBe("local:pull/1");
    expect(forge.prs[0].labels).toContain("needs-human");
    expect(forge.comments.some(c => c.n === 1 && c.marker === "<!-- strictly:gate -->")).toBe(true);
    const remoteLs = await git(root, ["ls-remote", path.join(root, "remote.git")]);
    expect(remoteLs).toContain("refs/heads/" + forge.prs[0].head.ref);
    const reportPath = path.join(root, "runs", nightId(new Date()), "report.md");
    const reportContent = fs.readFileSync(reportPath, "utf8");
    expect(reportContent).toContain("- ratchet:noImplicitAny:src/util.ts: needs_human");
  });
});
