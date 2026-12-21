import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readEvents } from "../../src/log/read-events.js";

describe("run log reader", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-events-"));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function eventLine(seq: number, text: string): string {
    return JSON.stringify({ seq, ts: "2026-01-05T16:00:00.000Z", night: "2026-01-05", role: "supervisor", type: "note", text, data: null, prevHash: "0", hash: String(seq) });
  }

  it("skips a torn last line", () => {
    const file = path.join(dir, "events.jsonl");
    fs.writeFileSync(file, eventLine(1, "a") + "\n" + "{\"seq\": 2, \"ty");
    const events = readEvents(file);
    expect(events.length).toBe(1);
    expect(events[0].text).toBe("a");
  });

  it("keeps only lines that look like events", () => {
    const file = path.join(dir, "events.jsonl");
    fs.writeFileSync(file, eventLine(1, "a") + "\n" + "[1, 2]\n" + "{\"type\": 3, \"text\": \"x\"}\n" + "\n" + eventLine(2, "b"));
    const events = readEvents(file);
    expect(events.length).toBe(2);
    expect(events[0].text).toBe("a");
    expect(events[1].text).toBe("b");
  });

  it("gives no events for a missing file", () => {
    const events = readEvents(path.join(dir, "non-existent"));
    expect(events).toEqual([]);
  });
});
