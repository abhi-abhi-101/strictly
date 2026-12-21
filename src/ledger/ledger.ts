import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

export type EffectBegin = { state: "new" } | { state: "intent" } | { state: "done"; result: unknown };
export type EffectRow = { key: string; kind: string; state: "intent" | "done"; result: unknown };
export type ItemRow = { night: string; id: string; job: string; flag: string | null; path: string; status: string; tier: string | null; attempts: number; prNumber: number | null };
export type SessionRow = { item: string; round: number; sessionId: string; startedAt: string; endedAt: string | null; exitCode: number | null; treeHash: string | null; requests: number | null };
export type ProofRow = { item: string; round: number; headTree: string; tier: string; result: unknown };
export type CheckRow = { item: string; headSha: string; name: string; conclusion: string; details: string };
export type ReceiptRow = { item: string; headSha: string; kind: string; issuer: string; independent: boolean; passed: boolean; payloadHash: string };

export class Ledger {
  private db: DatabaseSync;

  private constructor(db: DatabaseSync) {
    this.db = db;
  }

  static open(file: string): Ledger {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const db = new DatabaseSync(file);
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA busy_timeout = 5000");

    const versionRow = db.prepare("PRAGMA user_version").get() as { user_version: number };
    if (versionRow.user_version === 0) {
      db.exec(`BEGIN TRANSACTION;
        CREATE TABLE nights(night TEXT PRIMARY KEY, startedAt TEXT, endedAt TEXT, baseSha TEXT, configHash TEXT);
        CREATE TABLE items(night TEXT, id TEXT, job TEXT, flag TEXT, path TEXT, status TEXT, tier TEXT, attempts INTEGER, prNumber INTEGER, PRIMARY KEY (night, id));
        CREATE TABLE tirion_sessions(item TEXT, round INTEGER, sessionId TEXT, startedAt TEXT, endedAt TEXT, exitCode INTEGER, treeHash TEXT, requests INTEGER);
        CREATE TABLE proofs(item TEXT, round INTEGER, headTree TEXT, tier TEXT, result TEXT);
        CREATE TABLE checks(item TEXT, headSha TEXT, name TEXT, conclusion TEXT, details TEXT);
        CREATE TABLE receipts(item TEXT, headSha TEXT, kind TEXT, issuer TEXT, independent INTEGER, passed INTEGER, payloadHash TEXT);
        CREATE TABLE effects(key TEXT PRIMARY KEY, kind TEXT, state TEXT, result TEXT);
        PRAGMA user_version = 1;
      COMMIT;`);
    }
    return new Ledger(db);
  }

  close(): void {
    this.db.close();
  }

  private tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  startNight(night: string, baseSha: string, configHash: string, startedAt: string): void {
    const stmt = this.db.prepare("INSERT OR IGNORE INTO nights (night, startedAt, baseSha, configHash) VALUES (?, ?, ?, ?)");
    stmt.run(night, startedAt, baseSha, configHash);
  }

  endNight(night: string, endedAt: string): void {
    const stmt = this.db.prepare("UPDATE nights SET endedAt = ? WHERE night = ?");
    stmt.run(endedAt, night);
  }

  upsertItem(row: { night: string; id: string; job: string; flag: string | null; path: string }): void {
    const stmt = this.db.prepare("INSERT OR IGNORE INTO items (night, id, job, flag, path, status, attempts) VALUES (?, ?, ?, ?, ?, 'queued', 0)");
    stmt.run(row.night, row.id, row.job, row.flag, row.path);
  }

  setItemStatus(night: string, id: string, status: string, fields: { tier?: string; attempts?: number; prNumber?: number } = {}): void {
    this.tx(() => {
      const check = this.db.prepare("SELECT 1 FROM items WHERE night = ? AND id = ?").get(night, id);
      if (!check) throw new Error(`Item ${night}/${id} not found`);

      const setClauses: string[] = ["status = ?"];
      const params: (string | number)[] = [status];
      if (fields.tier !== undefined) {
        setClauses.push("tier = ?");
        params.push(fields.tier);
      }
      if (fields.attempts !== undefined) {
        setClauses.push("attempts = ?");
        params.push(fields.attempts);
      }
      if (fields.prNumber !== undefined) {
        setClauses.push("prNumber = ?");
        params.push(fields.prNumber);
      }
      params.push(night, id);
      this.db.prepare(`UPDATE items SET ${setClauses.join(", ")} WHERE night = ? AND id = ?`).run(...params);
    });
  }

  getItem(night: string, id: string): ItemRow | undefined {
    return this.db.prepare("SELECT * FROM items WHERE night = ? AND id = ?").get(night, id) as ItemRow | undefined;
  }

  listItems(night: string): ItemRow[] {
    return this.db.prepare("SELECT * FROM items WHERE night = ? ORDER BY id").all(night) as ItemRow[];
  }

  addSession(row: SessionRow): void {
    const stmt = this.db.prepare("INSERT INTO tirion_sessions (item, round, sessionId, startedAt, endedAt, exitCode, treeHash, requests) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
    stmt.run(
      row.item,
      row.round,
      row.sessionId,
      row.startedAt,
      row.endedAt ?? null,
      row.exitCode ?? null,
      row.treeHash ?? null,
      row.requests ?? null
    );
  }

  sessionsFor(item: string): SessionRow[] {
    return this.db.prepare("SELECT * FROM tirion_sessions WHERE item = ? ORDER BY round, startedAt").all(item) as SessionRow[];
  }

  addProof(row: ProofRow): void {
    const stmt = this.db.prepare("INSERT INTO proofs (item, round, headTree, tier, result) VALUES (?, ?, ?, ?, ?)");
    stmt.run(row.item, row.round, row.headTree, row.tier, JSON.stringify(row.result));
  }

  proofsFor(item: string): ProofRow[] {
    const rows = this.db.prepare("SELECT * FROM proofs WHERE item = ? ORDER BY round").all(item) as (ProofRow & { result: string })[];
    return rows.map(r => ({ ...r, result: JSON.parse(r.result) }));
  }

  addCheck(row: CheckRow): void {
    const stmt = this.db.prepare("INSERT INTO checks (item, headSha, name, conclusion, details) VALUES (?, ?, ?, ?, ?)");
    stmt.run(row.item, row.headSha, row.name, row.conclusion, row.details);
  }

  checksFor(item: string, headSha: string): CheckRow[] {
    return this.db.prepare("SELECT * FROM checks WHERE item = ? AND headSha = ?").all(item, headSha) as CheckRow[];
  }

  addReceipt(row: ReceiptRow): void {
    const stmt = this.db.prepare("INSERT INTO receipts (item, headSha, kind, issuer, independent, passed, payloadHash) VALUES (?, ?, ?, ?, ?, ?, ?)");
    stmt.run(row.item, row.headSha, row.kind, row.issuer, row.independent ? 1 : 0, row.passed ? 1 : 0, row.payloadHash);
  }

  receiptsFor(item: string, headSha?: string): ReceiptRow[] {
    let stmt;
    if (headSha) {
      stmt = this.db.prepare("SELECT * FROM receipts WHERE item = ? AND headSha = ?");
    } else {
      stmt = this.db.prepare("SELECT * FROM receipts WHERE item = ?");
    }
    const rows = (headSha ? stmt.all(item, headSha) : stmt.all(item)) as Array<Record<string, unknown>>;
    return rows.map(r => ({
      item: String(r.item),
      headSha: String(r.headSha),
      kind: String(r.kind),
      issuer: String(r.issuer),
      independent: Number(r.independent) === 1,
      passed: Number(r.passed) === 1,
      payloadHash: String(r.payloadHash),
    }));
  }

  beginEffect(key: string, kind: string): EffectBegin {
    return this.tx(() => {
      const row = this.db.prepare("SELECT * FROM effects WHERE key = ?").get(key) as EffectRow | undefined;
      if (!row) {
        this.db.prepare("INSERT INTO effects (key, kind, state, result) VALUES (?, ?, 'intent', NULL)").run(key, kind);
        return { state: "new" };
      }
      if (row.state === "intent") return { state: "intent" };
      return { state: "done", result: JSON.parse(row.result as string) };
    });
  }

  completeEffect(key: string, result: unknown): void {
    const info = this.db.prepare("UPDATE effects SET state = 'done', result = ? WHERE key = ?").run(JSON.stringify(result), key);
    if (info.changes === 0) throw new Error(`Effect ${key} not found`);
  }

  getEffect(key: string): EffectRow | undefined {
    const row = this.db.prepare("SELECT * FROM effects WHERE key = ?").get(key) as (EffectRow & { result: string | null }) | undefined;
    if (!row) return undefined;
    return { ...row, result: row.result ? JSON.parse(row.result) : null };
  }
}
