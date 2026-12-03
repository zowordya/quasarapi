/**
 * Хранилище: API-ключи пользователей и журнал использования.
 * Используется встроенный модуль node:sqlite (Node >= 22.13) — без нативных зависимостей.
 *
 * Ключи хранятся только в виде sha256-хеша; открытый ключ показывается один раз при создании.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

export interface ApiKeyRow {
  id: number;
  name: string;
  key_prefix: string;
  limit_usd: number | null;
  spent_usd: number;
  disabled: number;
  created_at: number;
}

export interface UsageRow {
  id: number;
  ts: number;
  key_id: number | null;
  key_name: string | null;
  model: string;
  channel: string | null;
  status: "ok" | "error";
  http_status: number | null;
  stream: number;
  prompt_tokens: number;
  completion_tokens: number;
  cost_usd: number;
  latency_ms: number;
  error: string | null;
}

export interface NewKey {
  id: number;
  name: string;
  /** Открытый ключ — показать пользователю, больше не сохраняется. */
  key: string;
}

export interface UsageSummary {
  requests: number;
  errors: number;
  promptTokens: number;
  completionTokens: number;
  costUsd: number;
  byModel: Array<{ model: string; requests: number; prompt_tokens: number; completion_tokens: number; cost_usd: number }>;
  byChannel: Array<{ channel: string; requests: number; errors: number }>;
}

const KEY_PREFIX = "sk-qua-";

export function hashKey(key: string): string {
  return crypto.createHash("sha256").update(key).digest("hex");
}

export class Store {
  private readonly db: DatabaseSync;

  constructor(file: string) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS api_keys (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        key_hash TEXT NOT NULL UNIQUE,
        key_prefix TEXT NOT NULL,
        limit_usd REAL,
        spent_usd REAL NOT NULL DEFAULT 0,
        disabled INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS usage (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        key_id INTEGER,
        key_name TEXT,
        model TEXT NOT NULL,
        channel TEXT,
        status TEXT NOT NULL,
        http_status INTEGER,
        stream INTEGER NOT NULL DEFAULT 0,
        prompt_tokens INTEGER NOT NULL DEFAULT 0,
        completion_tokens INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL NOT NULL DEFAULT 0,
        latency_ms INTEGER NOT NULL DEFAULT 0,
        error TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_usage_ts ON usage(ts);
      CREATE INDEX IF NOT EXISTS idx_usage_key ON usage(key_id);
    `);
  }

  // ---------------------------------------------------------------- keys

  createKey(name: string, limitUsd: number | null): NewKey {
    const key = KEY_PREFIX + crypto.randomBytes(24).toString("base64url");
    const prefix = key.slice(0, 12) + "…" + key.slice(-4);
    const now = Date.now();
    const res = this.db
      .prepare(
        `INSERT INTO api_keys (name, key_hash, key_prefix, limit_usd, spent_usd, disabled, created_at)
         VALUES (?, ?, ?, ?, 0, 0, ?)`,
      )
      .run(name, hashKey(key), prefix, limitUsd, now);
    return { id: Number(res.lastInsertRowid), name, key };
  }

  /** Найти активный ключ по открытому значению. */
  getKeyByValue(key: string): ApiKeyRow | undefined {
    const row = this.db
      .prepare("SELECT * FROM api_keys WHERE key_hash = ? AND disabled = 0")
      .get(hashKey(key)) as ApiKeyRow | undefined;
    return row;
  }

  listKeys(): ApiKeyRow[] {
    return this.db.prepare("SELECT * FROM api_keys ORDER BY id").all() as unknown as ApiKeyRow[];
  }

  getKey(id: number): ApiKeyRow | undefined {
    return this.db.prepare("SELECT * FROM api_keys WHERE id = ?").get(id) as ApiKeyRow | undefined;
  }

  setKeyDisabled(id: number, disabled: boolean): boolean {
    return Number(this.db.prepare("UPDATE api_keys SET disabled = ? WHERE id = ?").run(disabled ? 1 : 0, id).changes) > 0;
  }

  setKeyLimit(id: number, limitUsd: number | null): boolean {
    return Number(this.db.prepare("UPDATE api_keys SET limit_usd = ? WHERE id = ?").run(limitUsd, id).changes) > 0;
  }

  private addSpent(id: number, cost: number): void {
    this.db.prepare("UPDATE api_keys SET spent_usd = spent_usd + ? WHERE id = ?").run(cost, id);
  }

  /** Проверка бюджета: ключ с исчерпанным лимитом не обслуживается. */
  isOverLimit(key: ApiKeyRow): boolean {
    return key.limit_usd !== null && key.spent_usd >= key.limit_usd;
  }

  // --------------------------------------------------------------- usage

  recordUsage(u: Omit<UsageRow, "id" | "ts">): void {
    this.db
      .prepare(
        `INSERT INTO usage (ts, key_id, key_name, model, channel, status, http_status, stream,
          prompt_tokens, completion_tokens, cost_usd, latency_ms, error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        Date.now(), u.key_id, u.key_name, u.model, u.channel, u.status, u.http_status, u.stream,
        u.prompt_tokens, u.completion_tokens, u.cost_usd, u.latency_ms, u.error,
      );
    if (u.key_id !== null && u.cost_usd > 0) this.addSpent(u.key_id, u.cost_usd);
  }

  listUsage(limit = 100, keyId?: number, status?: string): UsageRow[] {
    const where: string[] = [];
    const params: SQLInputValue[] = [];
    if (keyId !== undefined) { where.push("key_id = ?"); params.push(keyId); }
    if (status) { where.push("status = ?"); params.push(status); }
    const sql = `SELECT * FROM usage ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY id DESC LIMIT ?`;
    params.push(Math.min(Math.max(1, limit), 1000));
    return this.db.prepare(sql).all(...(params as SQLInputValue[])) as unknown as UsageRow[];
  }

  summary(sinceMs: number): UsageSummary {
    const params = [sinceMs];
    const total = this.db
      .prepare(
        `SELECT COUNT(*) AS requests,
                SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) AS errors,
                COALESCE(SUM(prompt_tokens), 0) AS promptTokens,
                COALESCE(SUM(completion_tokens), 0) AS completionTokens,
                COALESCE(SUM(cost_usd), 0) AS costUsd
         FROM usage WHERE ts >= ?`,
      )
      .get(...params) as { requests: number; errors: number; promptTokens: number; completionTokens: number; costUsd: number };
    const byModel = this.db
      .prepare(
        `SELECT model, COUNT(*) AS requests, SUM(prompt_tokens) AS prompt_tokens,
                SUM(completion_tokens) AS completion_tokens, SUM(cost_usd) AS cost_usd
         FROM usage WHERE ts >= ? GROUP BY model ORDER BY requests DESC`,
      )
      .all(...params) as unknown as UsageSummary["byModel"];
    const byChannel = this.db
      .prepare(
        `SELECT COALESCE(channel, '-') AS channel, COUNT(*) AS requests,
                SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) AS errors
         FROM usage WHERE ts >= ? GROUP BY channel ORDER BY requests DESC`,
      )
      .all(...params) as unknown as UsageSummary["byChannel"];
    return {
      requests: Number(total.requests ?? 0),
      errors: Number(total.errors ?? 0),
      promptTokens: Number(total.promptTokens ?? 0),
      completionTokens: Number(total.completionTokens ?? 0),
      costUsd: Number(total.costUsd ?? 0),
      byModel: byModel.map((r) => ({ ...r, requests: Number(r.requests) })),
      byChannel: byChannel.map((r) => ({ ...r, requests: Number(r.requests), errors: Number(r.errors) })),
    };
  }

  close(): void {
    this.db.close();
  }
}
