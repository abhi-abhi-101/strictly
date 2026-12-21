import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { Writable } from "node:stream";
import type { Clock } from "../../src/util/time.js";
import { RunLog } from "../../src/log/runlog.js";
import { verifyRunCommand } from "../../src/commands/verify-run.js";
import { run } from "../../src/cli.js";

class MockWritable extends Writable {
  output = "";
  _write(chunk: Buffer | string, _encoding: BufferEncoding, callback: (error?: Error | null) => void) {
    this.output += chunk.toString();
    callback();
  }
}

describe("verify-run command", () => {
  let tmpDir: string;
  let stdout: MockWritable;
  let stderr: MockWritable;
  let i = 0;
  const clock: Clock = { now: () => new Date(Date.parse("2026-12-21T15:30:00Z") + i++ * 300000) };

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-verify-"));
    stdout = new MockWritable();
    stderr = new MockWritable();
    i = 0;
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("passes an intact run log", () => {
    const log = RunLog.open(tmpDir, "2026-12-21", { clock });
    for (let j = 0; j < 80; j++) log.append({ role: "Tirion", type: "note", text: "event" });
    const code = verifyRunCommand([tmpDir], { stdout, stderr });
    expect(code).toBe(0);
    expect(stdout.output).toContain("verify-run: PASS");
  });

  it("fails a run log with an edited event", () => {
    const log = RunLog.open(tmpDir, "2026-12-21", { clock });
    for (let j = 0; j < 80; j++) log.append({ role: "Tirion", type: "note", text: "event" });
    const file = path.join(tmpDir, "events.jsonl");
    const lines = fs.readFileSync(file, "utf8").split("\n");
    const edited = JSON.parse(lines[9]) as { text: string };
    edited.text = "edited";
    lines[9] = JSON.stringify(edited);
    fs.writeFileSync(file, lines.join("\n"));
    const code = verifyRunCommand([tmpDir], { stdout, stderr });
    expect(code).toBe(1);
    expect(stdout.output).toContain("FAIL  chain intact");
  });

  it("checks the untouched span against --untouched-hours", () => {
    const log = RunLog.open(tmpDir, "2026-12-21", { clock });
    for (let j = 0; j < 25; j++) log.append({ role: "Tirion", type: "note", text: "event" });
    expect(verifyRunCommand([tmpDir, "--untouched-hours", "1"], { stdout, stderr })).toBe(0);
    expect(verifyRunCommand([tmpDir], { stdout, stderr })).toBe(1);
  });

  it("rejects a missing folder and bad numbers", () => {
    expect(verifyRunCommand([], { stdout, stderr })).toBe(2);
    expect(stderr.output).toContain("Usage: strictly verify-run");

    expect(verifyRunCommand([tmpDir, "--untouched-hours", "abc"], { stdout, stderr })).toBe(2);
    expect(stderr.output).toContain("untouched-hours");

    expect(verifyRunCommand([tmpDir, "--max-gap-minutes", ""], { stdout, stderr })).toBe(2);
  });

  it("shows verify-run in help", async () => {
    const out = new MockWritable();
    const err = new MockWritable();
    await run(["help"], out, err);
    expect(out.output).toContain("verify-run");
  });
});
