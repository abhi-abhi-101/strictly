import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { Ledger } from "../../src/ledger/ledger.js";
import { DatabaseSync } from "node:sqlite";

describe("Ledger", () => {
  let tmpDir: string;
  let dbFile: string;
  let ledger: Ledger | undefined;

  function current(): Ledger {
    if (!ledger) throw new Error("ledger not open");
    return ledger;
  }

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "strictly-ledger-"));
    dbFile = path.join(tmpDir, "ledger.db");
    ledger = Ledger.open(dbFile);
  });

  afterEach(() => {
    if (ledger) {
      ledger.close();
      ledger = undefined;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("creates the file, migrates tables, and sets PRAGMA", () => {
    expect(fs.existsSync(dbFile)).toBe(true);
    const db = new DatabaseSync(dbFile);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 1 });
    expect(db.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
  });

  it("records an effect as intent, then as done with its result", () => {
    const l = current();
    expect(l.beginEffect("n1:item:push", "push")).toEqual({ state: "new" });
    expect(l.beginEffect("n1:item:push", "push")).toEqual({ state: "intent" });
    l.completeEffect("n1:item:push", { sha: "abc" });
    expect(l.beginEffect("n1:item:push", "push")).toEqual({ state: "done", result: { sha: "abc" } });
    expect(l.getEffect("n1:item:push")).toEqual({ key: "n1:item:push", kind: "push", state: "done", result: { sha: "abc" } });
    expect(() => l.completeEffect("missing", 1)).toThrow("Effect missing not found");
  });

  it("updates the status of an item and keeps it when the item is saved again", () => {
    const l = current();
    l.upsertItem({ night: "2025-01-01", id: "item1", job: "ratchet", flag: null, path: "src/a.ts" });
    l.setItemStatus("2025-01-01", "item1", "merged", { tier: "A", prNumber: 7 });
    const item = l.getItem("2025-01-01", "item1");
    expect(item).toBeDefined();
    expect(item).toMatchObject({ status: "merged", tier: "A", prNumber: 7, attempts: 0 });

    l.upsertItem({ night: "2025-01-01", id: "item1", job: "ratchet", flag: null, path: "src/a.ts" });
    expect(l.getItem("2025-01-01", "item1")?.tier).toBe("A");
    expect(l.listItems("2025-01-01")).toHaveLength(1);
    expect(() => l.setItemStatus("2025-01-01", "missing", "done")).toThrow();
  });

  it("lists the items of earlier nights only, oldest night first", () => {
    const l = current();
    l.upsertItem({ night: "2025-01-02", id: "b", job: "ratchet", flag: "noImplicitAny", path: "src/b.ts" });
    l.upsertItem({ night: "2025-01-01", id: "a", job: "shortcut", flag: null, path: "src/a.ts" });
    l.upsertItem({ night: "2025-01-03", id: "c", job: "ratchet", flag: "noImplicitAny", path: "src/c.ts" });
    const earlier = l.listItemsBefore("2025-01-03").map((row) => row.night + " " + row.id);
    expect(earlier).toEqual(["2025-01-01 a", "2025-01-02 b"]);
    expect(l.listItemsBefore("2025-01-01")).toEqual([]);
  });

  it("round-trips sessions, proofs, checks, and receipts", () => {
    const l = current();
    const item = "item1";
    l.addSession({ item, round: 1, sessionId: "s1", startedAt: "10:00", endedAt: "10:01", exitCode: 0, treeHash: "h1", requests: 10 });
    expect(l.sessionsFor(item)).toHaveLength(1);

    l.addProof({ item, round: 1, headTree: "h1", tier: "A", result: { ok: true } });
    expect(l.proofsFor(item)[0].result).toEqual({ ok: true });

    l.addCheck({ item, headSha: "sha1", name: "sonar", conclusion: "success", details: "{}" });
    expect(l.checksFor(item, "sha1")).toHaveLength(1);

    l.addReceipt({ item, headSha: "sha1", kind: "build", issuer: "tirion", independent: true, passed: true, payloadHash: "p1" });
    expect(l.receiptsFor(item, "sha1")[0]).toMatchObject({ independent: true, passed: true });
  });

  it("persists across re-open", () => {
    current().upsertItem({ night: "2025-01-01", id: "i1", job: "ratchet", flag: null, path: "p" });
    current().close();
    ledger = undefined;
    const ledger2 = Ledger.open(dbFile);
    expect(ledger2.getItem("2025-01-01", "i1")).toBeDefined();
    ledger = ledger2;
  });
});
