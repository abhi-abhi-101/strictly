import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { describe, it, beforeEach, afterEach, expect } from "vitest";
import { runTirion, RunTirionInput } from "../../src/migrate/tirion.js";

describe("runTirion", { timeout: 60000 }, () => {
  const FAKE = path.resolve("test/fake-tirion.ts");
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "tirion-test-"));
    const wt = path.join(root, "wt");
    fs.mkdirSync(path.join(wt, "lib"), { recursive: true });
    fs.writeFileSync(path.join(wt, "lib", "a.ts"), "export const a = 1;\n", "utf8");
  });

  afterEach(() => {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  const resultPath = () => path.join(root, "state", "r.json");

  const run = (brief: string, extra: Partial<RunTirionInput> = {}) => {
    const wt = path.join(root, "wt");
    return runTirion({
      worktree: wt,
      brief,
      model: "gemini-test",
      maxRequests: 5,
      timeoutSec: 30,
      settingsPath: "/x/night.toml",
      resultFile: resultPath(),
      command: process.execPath,
      commandArgs: [FAKE],
      ...extra,
    });
  };

  const raw = (): unknown => {
    const p = resultPath();
    const content = fs.readFileSync(p, "utf8");
    return JSON.parse(content);
  };

  it("runs a turn, reports the session id once and keeps host secrets out", async () => {
    process.env.STRICTLY_FAKE_SECRET = "leak-me";
    try {
      const collectedIds: string[] = [];
      const res = await run("FAKE ok\nEDIT lib/a.ts\n", {
        onSessionId: (id) => collectedIds.push(id),
      });

      expect(res.kind).toBe("ok");
      expect(res.sessionId).toBe("sess_fake0001");
      expect(res.requests).toBe(3);
      expect(res.model).toBe("gemini-test");
      expect(res.finalText).toContain("fake edit");

      const aContent = fs.readFileSync(path.join(root, "wt", "lib", "a.ts"), "utf8");
      expect(aContent.endsWith("// fake edit\n")).toBe(true);
      expect(collectedIds).toEqual(["sess_fake0001"]);

      expect(raw()).toMatchObject({
        fake_settings: "/x/night.toml",
        fake_leak: null,
        fake_args: expect.arrayContaining(["--max-model-requests", "5"]),
      });
    } finally {
      delete process.env.STRICTLY_FAKE_SECRET;
    }
  });

  it("resumes the given session", async () => {
    const res = await run("FAKE ok\n", {
      resumeSessionId: "sess_prev42",
    });

    expect(res.sessionId).toBe("sess_prev42");
    expect(raw()).toMatchObject({
      fake_args: expect.arrayContaining(["--resume", "sess_prev42"]),
    });
  });

  it("counts a refused edit and still finishes", async () => {
    const res = await run("FAKE denial\n");
    expect(res.kind).toBe("ok");
    expect(res.denials).toBe(1);
  });

  it("keeps the edits when the request budget runs out", async () => {
    const res = await run("FAKE steplimit\nEDIT lib/a.ts\n");
    expect(res.kind).toBe("step_limit");
    const aContent = fs.readFileSync(path.join(root, "wt", "lib", "a.ts"), "utf8");
    expect(aContent.endsWith("// fake edit\n")).toBe(true);
  });

  it("reports a permission ask", async () => {
    const res = await run("FAKE ask\n");
    expect(res.kind).toBe("asked_permission");
  });

  it("reports a bad key as a config error", async () => {
    const res = await run("FAKE key\n");
    expect(res.kind).toBe("config_error");
  });

  it("reports a daily rate limit", async () => {
    const res = await run("FAKE ratelimit\n");
    expect(res.kind).toBe("rate_limited");
    expect(res.daily).toBe(true);
  });

  it("reports a busy provider", async () => {
    const res = await run("FAKE busy\n");
    expect(res.kind).toBe("provider_busy");
  });

  it("reports a lost connection as a provider error", async () => {
    const res = await run("FAKE exit75\n");
    expect(res.kind).toBe("provider_error");
  });

  it("ignores a stale result file and stops a hung turn", async () => {
    const p = resultPath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(
      p,
      JSON.stringify({
        session_id: "sess_old",
        outcome: { status: "completed" },
        exit_code: 0,
      }),
      "utf8"
    );

    const start = Date.now();
    const res = await run("FAKE hang\n", {
      timeoutSec: 1,
      graceSec: 1,
    });
    const duration = Date.now() - start;

    expect(res.kind).toBe("timed_out");
    expect(res.timedOut).toBe(true);
    expect(res.sessionId).toBe("sess_fake0001");
    expect(duration).toBeLessThan(15000);
  });
});
