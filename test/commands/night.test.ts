import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as path from "node:path";
import * as fs from "node:fs";
import * as os from "node:os";
import { Writable } from "node:stream";
import { nightCommand, type NightCommandDeps } from "../../src/commands/night.js";
import type { Io } from "../../src/commands/io.js";
import { nightId } from "../../src/util/time.js";
import { RunLog } from "../../src/log/runlog.js";
import type { ChildExit } from "../../src/crew/supervisor.js";

class MockWritable extends Writable {
  data = "";
  override _write(chunk: Buffer | Uint8Array | string, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    this.data += chunk.toString();
    callback();
  }
}

describe("strictly night", () => {
  let root: string;
  let stdout: MockWritable;
  let stderr: MockWritable;
  let io: Io;
  const now = new Date("2026-01-05T16:00:00.000Z");
  const night = nightId(now);
  let runDir: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-night-"));
    runDir = path.join(root, "runs", night);
    fs.mkdirSync(path.dirname(runDir), { recursive: true });

    fs.writeFileSync(path.join(root, "strictly.config.json"), JSON.stringify({
      target: { repoDir: "target", githubRepo: "octo/target" },
      git: { authorEmail: "crew@example.com" },
      sonar: { organization: "CHANGE_ME", projectKeyTarget: "CHANGE_ME", projectKeyCrew: "CHANGE_ME" }
    }, null, 2));

    stdout = new MockWritable();
    stderr = new MockWritable();
    io = { stdout, stderr };
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function deps(exits: ChildExit[], spawned: string[][]): NightCommandDeps {
    let callCount = 0;
    return {
      spawnShift: (args: string[]) => {
        spawned.push(args);
        return {
          exited: Promise.resolve(exits[callCount++]),
          kill: () => undefined
        };
      },
      env: {},
      now: () => now,
      sleep: () => Promise.resolve(),
      onSignal: () => undefined
    };
  }

  function eventTexts(): string[] {
    const file = path.join(runDir, "events.jsonl");
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, "utf8").split("\n").filter((line) => line !== "").map((line) => {
      const event: unknown = JSON.parse(line);
      if (typeof event !== "object" || event === null || !("type" in event) || !("text" in event) || typeof event.type !== "string" || typeof event.text !== "string") {
        throw new Error("not an event: " + line);
      }
      return event.type + " " + event.text;
    });
  }

  it("passes the config and the item cap to the shift", async () => {
    const spawned: string[][] = [];
    const cfg = path.join(root, "strictly.config.json");
    const code = await nightCommand(["--config", cfg, "--max-items", "3"], io, deps([{ code: 0, signal: null }], spawned));
    expect(code).toBe(0);
    expect(spawned[0]).toEqual(["--config", cfg, "--max-items", "3"]);
    expect(stdout.data).toContain("supervisor: 0 restarts, exit code 0");
  });

  it("logs a person's restart of an unfinished night", async () => {
    RunLog.open(runDir, night).append({ role: "supervisor", type: "night.start", text: "night " + night + " starts" });
    const code = await nightCommand(["--config", path.join(root, "strictly.config.json")], io, deps([{ code: 0, signal: null }], []));
    expect(code).toBe(0);
    expect(eventTexts()).toContain("manual human restart of an unfinished night");
  });

  it("logs each restart in the night's run log", async () => {
    const code = await nightCommand(["--config", path.join(root, "strictly.config.json")], io, deps([{ code: 1, signal: null }, { code: 0, signal: null }], []));
    expect(code).toBe(0);
    expect(eventTexts()).toContain("auto-restart restart 1 of 5 after the shift stopped with exit code 1");
  });

  it("rejects a bad item count", async () => {
    const code = await nightCommand(["--max-items", "abc"], io, deps([], []));
    expect(code).toBe(2);
    expect(stderr.data).toContain("Usage: strictly night");
  });
});
