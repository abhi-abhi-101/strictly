import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";

const ItemRowSchema = z.object({
  night: z.string(),
  id: z.string(),
  job: z.string(),
  flag: z.string().nullable(),
  path: z.string(),
  status: z.string(),
  tier: z.string().nullable(),
  attempts: z.number(),
  prNumber: z.number().nullable(),
});

const SessionRowSchema = z.object({
  item: z.string(),
  round: z.number(),
  sessionId: z.string(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  exitCode: z.number().nullable(),
  treeHash: z.string().nullable(),
  requests: z.number().nullable(),
});

const StoredProofSchema = z.object({
  item: z.string(),
  round: z.number(),
  headTree: z.string(),
  tier: z.string(),
  result: z.string(),
});

const CheckRowSchema = z.object({
  item: z.string(),
  headSha: z.string(),
  name: z.string(),
  conclusion: z.string(),
  details: z.string(),
});

const StoredReceiptSchema = z.object({
  item: z.string(),
  headSha: z.string(),
  kind: z.string(),
  issuer: z.string(),
  independent: z.number(),
  passed: z.number(),
  payloadHash: z.string(),
});

const StoredEffectSchema = z.object({
  key: z.string(),
  kind: z.string(),
  state: z.enum(["intent", "done"]),
  result: z.string().nullable(),
});

const VersionSchema = z.object({
  user_version: z.number(),
});

function one<T>(schema: z.ZodType<T>, row: unknown): T | undefined {
  if (row === undefined || row === null) return undefined;
  return schema.parse(row);
}

function many<T>(schema: z.ZodType<T>, rows: unknown): T[] {
  return z.array(schema).parse(rows);
}

export type EffectBegin = { state: "new" } | { state: "intent" } | { state: "done"; result: unknown };
export type EffectRow = { key: string; kind: string; state: "intent" | "done"; result: unknown };
export type ItemRow = z.infer<typeof ItemRowSchema>;
export type SessionRow = z.infer<typeof SessionRowSchema>;
export type ProofRow = { item: string; round: number; headTree: string; tier: string; result: unknown };
export type CheckRow = z.infer<typeof CheckRowSchema>;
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

    const versionRow = one(VersionSchema, db.prepare("PRAGMA user_version").get());
    if (versionRow?.user_version === 0) {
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
    return one(ItemRowSchema, this.db.prepare("SELECT * FROM items WHERE night = ? AND id = ?").get(night, id));
  }

  listItems(night: string): ItemRow[] {
    return many(ItemRowSchema, this.db.prepare("SELECT * FROM items WHERE night = ? ORDER BY id").all(night));
  }

  listItemsBefore(night: string): ItemRow[] {
    return many(ItemRowSchema, this.db.prepare("SELECT * FROM items WHERE night < ? ORDER BY night, id").all(night));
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
    return many(SessionRowSchema, this.db.prepare("SELECT * FROM tirion_sessions WHERE item = ? ORDER BY round, startedAt").all(item));
  }

  addProof(row: ProofRow): void {
    const stmt = this.db.prepare("INSERT INTO proofs (item, round, headTree, tier, result) VALUES (?, ?, ?, ?, ?)");
    stmt.run(row.item, row.round, row.headTree, row.tier, JSON.stringify(row.result));
  }

  proofsFor(item: string): ProofRow[] {
    const rows = many(StoredProofSchema, this.db.prepare("SELECT * FROM proofs WHERE item = ? ORDER BY round").all(item));
    return rows.map(r => ({ ...r, result: JSON.parse(r.result) }));
  }

  addCheck(row: CheckRow): void {
    const stmt = this.db.prepare("INSERT INTO checks (item, headSha, name, conclusion, details) VALUES (?, ?, ?, ?, ?)");
    stmt.run(row.item, row.headSha, row.name, row.conclusion, row.details);
  }

  checksFor(item: string, headSha: string): CheckRow[] {
    return many(CheckRowSchema, this.db.prepare("SELECT * FROM checks WHERE item = ? AND headSha = ?").all(item, headSha));
  }

  addReceipt(row: ReceiptRow): void {
    const stmt = this.db.prepare("INSERT INTO receipts (item, headSha, kind, issuer, independent, passed, payloadHash) VALUES (?, ?, ?, ?, ?, ?, ?)");
    stmt.run(row.item, row.headSha, row.kind, row.issuer, row.independent ? 1 : 0, row.passed ? 1 : 0, row.payloadHash);
  }

  receiptsFor(item: string, headSha?: string): ReceiptRow[] {
    const stmt = headSha
      ? this.db.prepare("SELECT * FROM receipts WHERE item = ? AND headSha = ?")
      : this.db.prepare("SELECT * FROM receipts WHERE item = ?");
    const rows = many(StoredReceiptSchema, headSha ? stmt.all(item, headSha) : stmt.all(item));
    return rows.map(r => ({
      item: r.item,
      headSha: r.headSha,
      kind: r.kind,
      issuer: r.issuer,
      independent: r.independent === 1,
      passed: r.passed === 1,
      payloadHash: r.payloadHash,
    }));
  }

  beginEffect(key: string, kind: string): EffectBegin {
    return this.tx(() => {
      const row = one(StoredEffectSchema, this.db.prepare("SELECT * FROM effects WHERE key = ?").get(key));
      if (!row) {
        this.db.prepare("INSERT INTO effects (key, kind, state, result) VALUES (?, ?, 'intent', NULL)").run(key, kind);
        return { state: "new" };
      }
      if (row.state === "intent") return { state: "intent" };
      return { state: "done", result: row.result ? JSON.parse(row.result) : null };
    });
  }

  completeEffect(key: string, result: unknown): void {
    const info = this.db.prepare("UPDATE effects SET state = 'done', result = ? WHERE key = ?").run(JSON.stringify(result), key);
    if (info.changes === 0) throw new Error(`Effect ${key} not found`);
  }

  getEffect(key: string): EffectRow | undefined {
    const row = one(StoredEffectSchema, this.db.prepare("SELECT * FROM effects WHERE key = ?").get(key));
    if (!row) return undefined;
    return {
      key: row.key,
      kind: row.kind,
      state: row.state,
      result: row.result ? JSON.parse(row.result) : null,
    };
  }
}
