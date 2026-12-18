// モバイルアプリ・常駐連携向けの個人用 API トークン（DB にはハッシュのみ保存）
import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ApiTokenView } from "@karakuri/core";
import type { AuthUser } from "./sessions.js";

export const API_TOKEN_PREFIX = "krk_";

export interface StoredApiToken extends AuthUser {
  id: string;
  label: string;
  email: string;
  createdAt: string;
  lastUsedAt?: string;
}

export interface ApiTokenStore {
  /** 新しいトークンを発行し、1 度だけ平文の token を返す */
  create(user: AuthUser & { email: string }, label: string, now?: Date): Promise<{ token: string; item: ApiTokenView }>;
  list(): Promise<ApiTokenView[]>;
  verify(rawToken: string): Promise<StoredApiToken | null>;
  touch(rawToken: string, now?: Date): Promise<void>;
  delete(id: string): Promise<boolean>;
}

const hashToken = (token: string) => createHash("sha256").update(token).digest("base64url");
const newRawToken = () => `${API_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
const newTokenId = () => `tok_${randomBytes(8).toString("hex")}`;

const toView = (t: StoredApiToken): ApiTokenView => ({
  id: t.id,
  label: t.label,
  email: t.email,
  createdAt: t.createdAt,
  ...(t.lastUsedAt ? { lastUsedAt: t.lastUsedAt } : {}),
});

export const isPersonalApiToken = (token: string): boolean => token.startsWith(API_TOKEN_PREFIX) && token.length > API_TOKEN_PREFIX.length + 16;

export class MemoryApiTokenStore implements ApiTokenStore {
  private readonly byHash = new Map<string, StoredApiToken>();
  private readonly hashById = new Map<string, string>();

  async create(user: AuthUser & { email: string }, label: string, now = new Date()) {
    const token = newRawToken();
    const h = hashToken(token);
    const record: StoredApiToken = {
      id: newTokenId(),
      label: label.trim(),
      sub: user.sub,
      email: user.email.toLowerCase(),
      ...(user.name ? { name: user.name } : {}),
      createdAt: now.toISOString(),
    };
    this.byHash.set(h, record);
    this.hashById.set(record.id, h);
    return { token, item: toView(record) };
  }

  async list() {
    return [...this.byHash.values()].map(toView).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async verify(rawToken: string) {
    if (!isPersonalApiToken(rawToken)) return null;
    const found = this.byHash.get(hashToken(rawToken));
    return found ? { ...found } : null;
  }

  async touch(rawToken: string, now = new Date()) {
    const h = hashToken(rawToken);
    const cur = this.byHash.get(h);
    if (cur) this.byHash.set(h, { ...cur, lastUsedAt: now.toISOString() });
  }

  async delete(id: string) {
    const h = this.hashById.get(id);
    if (!h) return false;
    this.hashById.delete(id);
    return this.byHash.delete(h);
  }
}

export class SqliteApiTokenStore implements ApiTokenStore {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS api_tokens (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      doc TEXT NOT NULL
    )`);
  }

  async create(user: AuthUser & { email: string }, label: string, now = new Date()) {
    const token = newRawToken();
    const h = hashToken(token);
    const record: StoredApiToken = {
      id: newTokenId(),
      label: label.trim(),
      sub: user.sub,
      email: user.email.toLowerCase(),
      ...(user.name ? { name: user.name } : {}),
      createdAt: now.toISOString(),
    };
    this.db.prepare("INSERT INTO api_tokens(id, token_hash, doc) VALUES (?, ?, ?)").run(record.id, h, JSON.stringify(record));
    return { token, item: toView(record) };
  }

  async list() {
    const rows = this.db.prepare("SELECT doc FROM api_tokens").all() as { doc: string }[];
    return rows
      .map((r) => toView(JSON.parse(r.doc) as StoredApiToken))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async verify(rawToken: string) {
    if (!isPersonalApiToken(rawToken)) return null;
    const row = this.db.prepare("SELECT doc FROM api_tokens WHERE token_hash = ?").get(hashToken(rawToken)) as { doc: string } | undefined;
    return row ? (JSON.parse(row.doc) as StoredApiToken) : null;
  }

  async touch(rawToken: string, now = new Date()) {
    const h = hashToken(rawToken);
    const row = this.db.prepare("SELECT doc FROM api_tokens WHERE token_hash = ?").get(h) as { doc: string } | undefined;
    if (!row) return;
    const cur = JSON.parse(row.doc) as StoredApiToken;
    this.db.prepare("UPDATE api_tokens SET doc = ? WHERE token_hash = ?").run(JSON.stringify({ ...cur, lastUsedAt: now.toISOString() }), h);
  }

  async delete(id: string) {
    return Number(this.db.prepare("DELETE FROM api_tokens WHERE id = ?").run(id).changes) > 0;
  }
}
