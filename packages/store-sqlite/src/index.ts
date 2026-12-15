import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type {
  AgentProfile,
  ChatMessage,
  MessageRepo,
  ModelConfig,
  ProviderConfig,
  Repository,
  SecretStore,
  Session,
  SessionRepo,
  Settings,
  SettingsRepo,
  Stores,
} from "@karakuri/core";

const MIGRATIONS: string[] = [
  `
  CREATE TABLE providers (id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  CREATE TABLE models    (id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  CREATE TABLE agents    (id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  CREATE TABLE sessions  (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, updated_at TEXT NOT NULL, doc TEXT NOT NULL);
  CREATE INDEX sessions_agent ON sessions(agent_id);
  CREATE TABLE messages  (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, session_id TEXT NOT NULL, doc TEXT NOT NULL);
  CREATE INDEX messages_session ON messages(session_id, seq);
  CREATE TABLE settings  (key TEXT PRIMARY KEY, doc TEXT NOT NULL);
  CREATE TABLE secrets   (ref TEXT PRIMARY KEY, iv BLOB NOT NULL, tag BLOB NOT NULL, data BLOB NOT NULL);
  `,
];

export function openDatabase(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  const version = (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
  for (let v = version; v < MIGRATIONS.length; v++) {
    db.exec("BEGIN");
    try {
      db.exec(MIGRATIONS[v]!);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  return db;
}

class DocRepo<T extends { id: string }> implements Repository<T> {
  constructor(
    protected readonly db: DatabaseSync,
    protected readonly table: "providers" | "models" | "agents",
  ) {}
  async list(): Promise<T[]> {
    return (this.db.prepare(`SELECT doc FROM ${this.table} ORDER BY id`).all() as { doc: string }[]).map((r) => JSON.parse(r.doc));
  }
  async get(id: string): Promise<T | null> {
    const r = this.db.prepare(`SELECT doc FROM ${this.table} WHERE id = ?`).get(id) as { doc: string } | undefined;
    return r ? JSON.parse(r.doc) : null;
  }
  async upsert(value: T): Promise<T> {
    this.db.prepare(`INSERT INTO ${this.table}(id, doc) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET doc = excluded.doc`).run(value.id, JSON.stringify(value));
    return value;
  }
  async delete(id: string): Promise<boolean> {
    return Number(this.db.prepare(`DELETE FROM ${this.table} WHERE id = ?`).run(id).changes) > 0;
  }
}

class SqliteSessionRepo implements SessionRepo {
  constructor(private readonly db: DatabaseSync) {}
  async list(): Promise<Session[]> {
    return (this.db.prepare("SELECT doc FROM sessions ORDER BY updated_at DESC").all() as { doc: string }[]).map((r) => JSON.parse(r.doc));
  }
  async listByAgent(agentId: string): Promise<Session[]> {
    return (this.db.prepare("SELECT doc FROM sessions WHERE agent_id = ? ORDER BY updated_at DESC").all(agentId) as { doc: string }[]).map((r) =>
      JSON.parse(r.doc),
    );
  }
  async get(id: string): Promise<Session | null> {
    const r = this.db.prepare("SELECT doc FROM sessions WHERE id = ?").get(id) as { doc: string } | undefined;
    return r ? JSON.parse(r.doc) : null;
  }
  async upsert(s: Session): Promise<Session> {
    this.db
      .prepare(
        "INSERT INTO sessions(id, agent_id, updated_at, doc) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET agent_id = excluded.agent_id, updated_at = excluded.updated_at, doc = excluded.doc",
      )
      .run(s.id, s.agentId, s.updatedAt, JSON.stringify(s));
    return s;
  }
  async delete(id: string): Promise<boolean> {
    return Number(this.db.prepare("DELETE FROM sessions WHERE id = ?").run(id).changes) > 0;
  }
}

class SqliteMessageRepo implements MessageRepo {
  constructor(private readonly db: DatabaseSync) {}
  async append(messages: ChatMessage[]): Promise<void> {
    const stmt = this.db.prepare("INSERT INTO messages(id, session_id, doc) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET doc = excluded.doc");
    this.db.exec("BEGIN");
    try {
      for (const m of messages) stmt.run(m.id, m.sessionId, JSON.stringify(m));
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  async listBySession(sessionId: string): Promise<ChatMessage[]> {
    return (this.db.prepare("SELECT doc FROM messages WHERE session_id = ? ORDER BY seq").all(sessionId) as { doc: string }[]).map((r) => JSON.parse(r.doc));
  }
  async deleteBySession(sessionId: string): Promise<void> {
    this.db.prepare("DELETE FROM messages WHERE session_id = ?").run(sessionId);
  }
}

class SqliteSettingsRepo implements SettingsRepo {
  constructor(private readonly db: DatabaseSync) {}
  async get(): Promise<Settings> {
    const r = this.db.prepare("SELECT doc FROM settings WHERE key = 'global'").get() as { doc: string } | undefined;
    return r ? JSON.parse(r.doc) : {};
  }
  async update(patch: Partial<Settings>): Promise<Settings> {
    const next: Settings = { ...(await this.get()), ...patch };
    for (const k of Object.keys(next) as (keyof Settings)[]) if (next[k] === undefined) delete next[k];
    this.db.prepare("INSERT INTO settings(key, doc) VALUES ('global', ?) ON CONFLICT(key) DO UPDATE SET doc = excluded.doc").run(JSON.stringify(next));
    return next;
  }
}

/** AES-256-GCM で暗号化して保存する。鍵は 32 バイト */
export class SqliteSecretStore implements SecretStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly key: Buffer,
  ) {
    if (key.length !== 32) throw new Error("secret key must be 32 bytes");
  }
  async get(ref: string): Promise<string | undefined> {
    const r = this.db.prepare("SELECT iv, tag, data FROM secrets WHERE ref = ?").get(ref) as { iv: Uint8Array; tag: Uint8Array; data: Uint8Array } | undefined;
    if (!r) return undefined;
    const d = createDecipheriv("aes-256-gcm", this.key, r.iv);
    d.setAAD(Buffer.from(ref));
    d.setAuthTag(r.tag);
    return Buffer.concat([d.update(r.data), d.final()]).toString("utf8");
  }
  async set(ref: string, value: string): Promise<void> {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.key, iv);
    c.setAAD(Buffer.from(ref));
    const data = Buffer.concat([c.update(value, "utf8"), c.final()]);
    this.db
      .prepare("INSERT INTO secrets(ref, iv, tag, data) VALUES (?, ?, ?, ?) ON CONFLICT(ref) DO UPDATE SET iv = excluded.iv, tag = excluded.tag, data = excluded.data")
      .run(ref, iv, c.getAuthTag(), data);
  }
  async delete(ref: string): Promise<void> {
    this.db.prepare("DELETE FROM secrets WHERE ref = ?").run(ref);
  }
  async has(ref: string): Promise<boolean> {
    return !!this.db.prepare("SELECT 1 FROM secrets WHERE ref = ?").get(ref);
  }
}

export function createSqliteStores(db: DatabaseSync, secretKey: Buffer): Stores {
  return {
    providers: new DocRepo<ProviderConfig>(db, "providers"),
    models: new DocRepo<ModelConfig>(db, "models"),
    agents: new DocRepo<AgentProfile>(db, "agents"),
    sessions: new SqliteSessionRepo(db),
    messages: new SqliteMessageRepo(db),
    settings: new SqliteSettingsRepo(db),
    secrets: new SqliteSecretStore(db, secretKey),
  };
}
