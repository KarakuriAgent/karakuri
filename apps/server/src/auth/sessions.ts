// ログインセッション（ブラウザのクッキーに対応するサーバー側の記録）
import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export interface AuthUser {
  sub: string;
  email?: string;
  name?: string;
}

export interface AuthSession extends AuthUser {
  createdAt: number;
  expiresAt: number;
  lastSeenAt: number;
}

export interface AuthSessionStore {
  /** 新しいセッションを作り、クッキーに入れるトークンを返す */
  create(user: AuthUser, ttlMs: number): Promise<{ token: string; session: AuthSession }>;
  get(token: string): Promise<AuthSession | null>;
  touch(token: string, now: number): Promise<void>;
  delete(token: string): Promise<void>;
  purgeExpired(now: number): Promise<void>;
}

/** DB にはトークンのハッシュだけを保存する（DB が漏れてもクッキーを偽造できない） */
const hash = (token: string) => createHash("sha256").update(token).digest("base64url");
const newToken = () => randomBytes(32).toString("base64url");

export class MemoryAuthSessionStore implements AuthSessionStore {
  private readonly items = new Map<string, AuthSession>();
  async create(user: AuthUser, ttlMs: number) {
    const token = newToken();
    const now = Date.now();
    const session: AuthSession = { ...user, createdAt: now, expiresAt: now + ttlMs, lastSeenAt: now };
    this.items.set(hash(token), session);
    return { token, session };
  }
  async get(token: string) {
    const s = this.items.get(hash(token));
    return s && s.expiresAt > Date.now() ? { ...s } : null;
  }
  async touch(token: string, now: number) {
    const s = this.items.get(hash(token));
    if (s) s.lastSeenAt = now;
  }
  async delete(token: string) {
    this.items.delete(hash(token));
  }
  async purgeExpired(now: number) {
    for (const [k, s] of this.items) if (s.expiresAt <= now) this.items.delete(k);
  }
}

export class SqliteAuthSessionStore implements AuthSessionStore {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS auth_sessions (
      id_hash TEXT PRIMARY KEY, doc TEXT NOT NULL, expires_at INTEGER NOT NULL)`);
  }
  async create(user: AuthUser, ttlMs: number) {
    const token = newToken();
    const now = Date.now();
    const session: AuthSession = { ...user, createdAt: now, expiresAt: now + ttlMs, lastSeenAt: now };
    this.db.prepare("INSERT INTO auth_sessions(id_hash, doc, expires_at) VALUES (?, ?, ?)").run(hash(token), JSON.stringify(session), session.expiresAt);
    return { token, session };
  }
  async get(token: string) {
    const r = this.db.prepare("SELECT doc FROM auth_sessions WHERE id_hash = ? AND expires_at > ?").get(hash(token), Date.now()) as { doc: string } | undefined;
    return r ? (JSON.parse(r.doc) as AuthSession) : null;
  }
  async touch(token: string, now: number) {
    const s = await this.get(token);
    if (s) this.db.prepare("UPDATE auth_sessions SET doc = ? WHERE id_hash = ?").run(JSON.stringify({ ...s, lastSeenAt: now }), hash(token));
  }
  async delete(token: string) {
    this.db.prepare("DELETE FROM auth_sessions WHERE id_hash = ?").run(hash(token));
  }
  async purgeExpired(now: number) {
    this.db.prepare("DELETE FROM auth_sessions WHERE expires_at <= ?").run(now);
  }
}
