import { describe, it, expect } from "vitest";
import { run, scrubbedEnv } from "../../src/util/exec.js";
import os from "node:os";
import fs from "node:fs";

describe("exec", () => {
  it("runs success", async () => {
    const res = await run(process.execPath, ["-e", "process.stdout.write('hi')"]);
    expect(res).toMatchObject({ ok: true, code: 0, stdout: "hi" });
  });

  it("runs error code", async () => {
    const res = await run(process.execPath, ["-e", "process.exit(3)"]);
    expect(res).toMatchObject({ ok: false, code: 3 });
  });

  it("runs stderr", async () => {
    const res = await run(process.execPath, ["-e", "process.stderr.write('err')"]);
    expect(res).toMatchObject({ stderr: "err" });
  });

  it("handles input", async () => {
    const res = await run(process.execPath, ["-e", "process.stdin.pipe(process.stdout)"], { input: "abc" });
    expect(res.stdout).toBe("abc");
  });

  it("handles large input", async () => {
    const res = await run(process.execPath, ["-e", "process.exit(0)"], { input: "x".repeat(1024 * 1024) });
    expect(res.ok).toBe(true);
  });

  it("handles timeout", async () => {
    const res = await run(process.execPath, ["-e", "setTimeout(() => {}, 10000)"], { timeoutMs: 200 });
    expect(res.timedOut).toBe(true);
    expect(res.ok).toBe(false);
  });

  it("handles maxBuffer", async () => {
    const res = await run(process.execPath, ["-e", "process.stdout.write('x'.repeat(100))"], { maxBuffer: 10 });
    expect(res.stdout.length).toBe(10);
  });

  it("handles cwd", async () => {
    const tmp = os.tmpdir();
    const res = await run(process.execPath, ["-e", "process.stdout.write(process.cwd())"], { cwd: tmp });
    expect(res.stdout).toBe(fs.realpathSync(tmp));
  });

  it("handles missing command", async () => {
    const res = await run("strictly-no-such-command-xyz", []);
    expect(res.ok).toBe(false);
    expect(res.code).toBeNull();
    expect(res.stderr.length).toBeGreaterThan(0);
  });

  it("scrubbedEnv", () => {
    process.env.STRICTLY_TEST_ONLY = "1";
    const env = scrubbedEnv({ FOO: "bar", SKIP: undefined });
    delete process.env.STRICTLY_TEST_ONLY;
    expect(env).toHaveProperty("FOO", "bar");
    expect(env).toHaveProperty("CI", "1");
    expect(env).not.toHaveProperty("SKIP");
    expect(env).not.toHaveProperty("STRICTLY_TEST_ONLY");
  });

  it("uses env", async () => {
    const env = scrubbedEnv({ FOO: "bar" });
    const res = await run(process.execPath, ["-e", "process.stdout.write(process.env.FOO ?? '')"], { env });
    expect(res.stdout).toBe("bar");
  });
});
