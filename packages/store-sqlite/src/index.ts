import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type {
  AgentProfile,
  BotGroup,
  ChatMessage,
  InboxItem,
  InboxRepo,
  MemoryItem,
  MemoryRepo,
  MemoryRevision,
  MessageRepo,
  ModelConfig,
  OpenQuestion,
  PluginDedupeRepo,
  PluginKvEntry,
  PluginKvRepo,
  ProviderConfig,
  Repository,
  SecretStore,
  Session,
  SessionRepo,
  Share,
  Settings,
  SettingsRepo,
  Stores,
  ApprovalSummary,
  PushDevice,
  RemoteTask,
  Schedule,
  ScheduleRepo,
  ScheduleRun,
  Subscription,
  ToolApproval,
  ToolApprovalRepo,
  ToolOutput,
  ToolFile,
  ToolFileRepo,
  AppView,
  AppViewRepo,
  ToolOutputRepo,
  ToolProviderConfig,
} from "@karakuri/core";
import { MAX_MEMORY_REVISIONS, MAX_SCHEDULE_RUNS } from "@karakuri/core";

/** 検索に入れる文字。ユーザーと Bot の発言の text だけ（思考・道具の結果は入れない）。1 列 t を返す */
const SEARCH_TEXT = (doc: string) =>
  `SELECT group_concat(json_extract(p.value, '$.text'), char(10)) AS t FROM json_each(${doc}, '$.parts') p
   WHERE json_extract(p.value, '$.type') = 'text' AND json_extract(${doc}, '$.role') IN ('user', 'assistant')`;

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
  // チャット用エージェント（1 体）と Bot を分ける。既定のエージェントをチャット用にし、残りは Bot にする
  `
  UPDATE agents SET doc = json_set(doc, '$.kind', 'bot');
  UPDATE agents SET doc = json_set(doc, '$.kind', 'chat') WHERE id = COALESCE(
    (SELECT id FROM agents WHERE id = (SELECT json_extract(doc, '$.defaultAgentId') FROM settings WHERE key = 'global')),
    (SELECT MIN(id) FROM agents));
  CREATE UNIQUE INDEX agents_chat ON agents(json_extract(doc, '$.kind')) WHERE json_extract(doc, '$.kind') = 'chat';
  UPDATE settings SET doc = json_remove(doc, '$.defaultAgentId') WHERE key = 'global';

  ALTER TABLE sessions ADD COLUMN kind TEXT NOT NULL DEFAULT 'chat';
  UPDATE sessions SET agent_id = COALESCE((SELECT id FROM agents WHERE json_extract(doc, '$.kind') = 'chat'), agent_id);
  UPDATE sessions SET doc = json_set(doc, '$.kind', 'chat', '$.agentId', agent_id);
  CREATE UNIQUE INDEX sessions_bot ON sessions(agent_id) WHERE kind = 'bot';

  CREATE TABLE inbox (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, agent_id TEXT NOT NULL, chain_id TEXT NOT NULL, status TEXT NOT NULL, doc TEXT NOT NULL);
  CREATE INDEX inbox_agent ON inbox(agent_id, status, seq);
  CREATE INDEX inbox_chain ON inbox(chain_id, seq);
  `,
  // 中期記憶
  `
  CREATE TABLE memory_items (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, agent_id TEXT NOT NULL, status TEXT NOT NULL, doc TEXT NOT NULL);
  CREATE INDEX memory_items_agent ON memory_items(agent_id, status, seq);
  CREATE TABLE memory_revisions (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, agent_id TEXT NOT NULL, doc TEXT NOT NULL);
  CREATE INDEX memory_revisions_agent ON memory_revisions(agent_id, seq);
  `,
  // Bot のグループ。今ある Bot はメイングループに入れる（今までどおり互いにやりとりできる）
  `
  CREATE TABLE groups (id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  INSERT INTO groups(id, doc) VALUES ('main', json_object('id', 'main', 'name', 'メイン', 'order', 0, 'createdAt', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')));
  UPDATE agents SET doc = json_set(doc, '$.groupId', 'main') WHERE json_extract(doc, '$.kind') = 'bot';
  `,
  // 道具の提供元と、切り詰めた結果の全文。これまで登録できる提供元はなかったので、残っている割り当ては空に戻す
  `
  CREATE TABLE tool_providers (id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  CREATE TABLE tool_outputs (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE INDEX tool_outputs_session ON tool_outputs(session_id);
  UPDATE agents SET doc = json_set(doc, '$.tools', json('[]')) WHERE json_array_length(doc, '$.tools') > 0;
  `,
  // 道具を使う前の承認
  `
  CREATE TABLE tool_approvals (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, session_id TEXT NOT NULL, status TEXT NOT NULL, doc TEXT NOT NULL);
  CREATE INDEX tool_approvals_session ON tool_approvals(session_id);
  CREATE INDEX tool_approvals_status ON tool_approvals(status, seq);
  `,
  // 外のサーバーのリソースの購読
  `
  CREATE TABLE subscriptions (id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  `,
  // 外のサーバーで続いている処理
  `
  CREATE TABLE remote_tasks (id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  `,
  // 外のサーバーが用意した画面
  `
  CREATE TABLE app_views (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, doc TEXT NOT NULL);
  CREATE INDEX app_views_session ON app_views(session_id);
  `,
  // 予定と、実行の記録
  `
  CREATE TABLE schedules (id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  CREATE TABLE schedule_runs (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, schedule_id TEXT NOT NULL, status TEXT NOT NULL, doc TEXT NOT NULL);
  CREATE INDEX schedule_runs_schedule ON schedule_runs(schedule_id, seq);
  `,
  // 通知を受け取る端末
  `
  CREATE TABLE push_devices (id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  `,
  // 道具が作ったファイル（生成した画像など）
  `
  CREATE TABLE tool_files (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, name TEXT NOT NULL, mime_type TEXT NOT NULL, data BLOB NOT NULL, created_at TEXT NOT NULL);
  CREATE INDEX tool_files_session ON tool_files(session_id);
  `,
  // 外部プラグインの KVS と重複排除
  `
  CREATE TABLE plugin_kv (plugin_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (plugin_id, key));
  CREATE TABLE plugin_dedupe (plugin_id TEXT NOT NULL, bot_id TEXT NOT NULL, dedupe_key TEXT NOT NULL, expires_at TEXT NOT NULL, PRIMARY KEY (plugin_id, bot_id, dedupe_key));
  CREATE INDEX plugin_dedupe_expires ON plugin_dedupe(expires_at);
  `,
  // 会話の検索。ユーザーと Bot の発言の文字だけを、メッセージの保存と一緒に索引へ入れる
  `
  CREATE VIRTUAL TABLE message_search USING fts5(text, tokenize = 'trigram');
  CREATE TRIGGER message_search_insert AFTER INSERT ON messages BEGIN
    INSERT INTO message_search(rowid, text) SELECT new.seq, t FROM (${SEARCH_TEXT("new.doc")}) WHERE t IS NOT NULL AND t != '';
  END;
  CREATE TRIGGER message_search_update AFTER UPDATE OF doc ON messages BEGIN
    DELETE FROM message_search WHERE rowid = old.seq;
    INSERT INTO message_search(rowid, text) SELECT new.seq, t FROM (${SEARCH_TEXT("new.doc")}) WHERE t IS NOT NULL AND t != '';
  END;
  CREATE TRIGGER message_search_delete AFTER DELETE ON messages BEGIN
    DELETE FROM message_search WHERE rowid = old.seq;
  END;
  INSERT INTO message_search(rowid, text) SELECT seq, t FROM (SELECT m.seq, (${SEARCH_TEXT("m.doc")}) AS t FROM messages m) WHERE t IS NOT NULL AND t != '';
  `,
  // 道具の途中で、答えを待っている質問の控え
  `
  CREATE TABLE open_questions (id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  `,
  // Bot どうしの共有
  `
  CREATE TABLE shares (id TEXT PRIMARY KEY, doc TEXT NOT NULL);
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
    protected readonly table: "providers" | "models" | "agents" | "groups" | "tool_providers" | "subscriptions" | "open_questions" | "remote_tasks" | "schedules" | "push_devices" | "shares",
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

class SqliteScheduleRepo extends DocRepo<Schedule> implements ScheduleRepo {
  constructor(db: DatabaseSync) {
    super(db, "schedules");
  }
  private parse(rows: unknown[]): ScheduleRun[] {
    return (rows as { doc: string }[]).map((r) => JSON.parse(r.doc));
  }
  private tx(fn: () => void): void {
    this.db.exec("BEGIN");
    try {
      fn();
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  async begin(s: Schedule, r: ScheduleRun): Promise<void> {
    this.tx(() => {
      this.db.prepare("UPDATE schedules SET doc = ? WHERE id = ?").run(JSON.stringify(s), s.id);
      this.db.prepare("INSERT INTO schedule_runs(id, schedule_id, status, doc) VALUES (?, ?, ?, ?)").run(r.id, r.scheduleId, r.status, JSON.stringify(r));
      this.db
        .prepare("DELETE FROM schedule_runs WHERE schedule_id = ? AND seq NOT IN (SELECT seq FROM schedule_runs WHERE schedule_id = ? ORDER BY seq DESC LIMIT ?)")
        .run(s.id, s.id, MAX_SCHEDULE_RUNS);
    });
  }
  async saveRun(r: ScheduleRun): Promise<void> {
    this.db.prepare("UPDATE schedule_runs SET status = ?, doc = ? WHERE id = ?").run(r.status, JSON.stringify(r), r.id);
  }
  async listRuns(scheduleId: string, limit = MAX_SCHEDULE_RUNS): Promise<ScheduleRun[]> {
    return this.parse(this.db.prepare("SELECT doc FROM schedule_runs WHERE schedule_id = ? ORDER BY seq DESC LIMIT ?").all(scheduleId, limit));
  }
  async listOpenRuns(): Promise<ScheduleRun[]> {
    return this.parse(this.db.prepare("SELECT doc FROM schedule_runs WHERE status IN ('script', 'delivering') ORDER BY seq").all());
  }
  async deleteRun(id: string): Promise<void> {
    this.db.prepare("DELETE FROM schedule_runs WHERE id = ?").run(id);
  }
  override async delete(id: string): Promise<boolean> {
    let found = false;
    this.tx(() => {
      this.db.prepare("DELETE FROM schedule_runs WHERE schedule_id = ?").run(id);
      found = Number(this.db.prepare("DELETE FROM schedules WHERE id = ?").run(id).changes) > 0;
    });
    return found;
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
        "INSERT INTO sessions(id, kind, agent_id, updated_at, doc) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET agent_id = excluded.agent_id, updated_at = excluded.updated_at, doc = excluded.doc",
      )
      .run(s.id, s.kind, s.agentId, s.updatedAt, JSON.stringify(s));
    return s;
  }
  /** 途中で await しないので、読んでから書くまでにほかの更新は入らない */
  async patch(id: string, patch: Partial<Session>): Promise<Session | null> {
    const r = this.db.prepare("SELECT doc FROM sessions WHERE id = ?").get(id) as { doc: string } | undefined;
    if (!r) return null;
    const next = JSON.parse(JSON.stringify({ ...JSON.parse(r.doc), ...patch })) as Session; // undefined の項目は消える
    this.db.prepare("UPDATE sessions SET updated_at = ?, doc = ? WHERE id = ?").run(next.updatedAt, JSON.stringify(next), id);
    return next;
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
  async get(id: string): Promise<ChatMessage | null> {
    const r = this.db.prepare("SELECT doc FROM messages WHERE id = ?").get(id) as { doc: string } | undefined;
    return r ? JSON.parse(r.doc) : null;
  }
  async delete(id: string): Promise<void> {
    this.db.prepare("DELETE FROM messages WHERE id = ?").run(id);
  }
  async listBySession(sessionId: string): Promise<ChatMessage[]> {
    return (this.db.prepare("SELECT doc FROM messages WHERE session_id = ? ORDER BY seq").all(sessionId) as { doc: string }[]).map((r) => JSON.parse(r.doc));
  }
  async page(sessionId: string, q: { limit: number; before?: string }) {
    let before = Number.MAX_SAFE_INTEGER;
    if (q.before) {
      const r = this.db.prepare("SELECT seq FROM messages WHERE id = ? AND session_id = ?").get(q.before, sessionId) as { seq: number } | undefined;
      if (!r) return null;
      before = r.seq;
    }
    const rows = this.db
      .prepare("SELECT doc FROM messages WHERE session_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?")
      .all(sessionId, before, q.limit + 1) as { doc: string }[];
    return { messages: rows.slice(0, q.limit).reverse().map((r) => JSON.parse(r.doc) as ChatMessage), hasMore: rows.length > q.limit };
  }
  private seqOf(sessionId: string, id: string): number | undefined {
    return (this.db.prepare("SELECT seq FROM messages WHERE id = ? AND session_id = ?").get(id, sessionId) as { seq: number } | undefined)?.seq;
  }
  async pageThrough(sessionId: string, q: { through: string; limit: number; context: number }) {
    const seq = this.seqOf(sessionId, q.through);
    if (seq === undefined) return null;
    const nth = (before: number, offset: number) =>
      (this.db.prepare("SELECT seq FROM messages WHERE session_id = ? AND seq <= ? ORDER BY seq DESC LIMIT 1 OFFSET ?").get(sessionId, before, offset) as { seq: number } | undefined)?.seq ?? 0;
    const from = Math.min(nth(seq, q.context), nth(Number.MAX_SAFE_INTEGER, q.limit - 1));
    const rows = this.db.prepare("SELECT doc FROM messages WHERE session_id = ? AND seq >= ? ORDER BY seq").all(sessionId, from) as { doc: string }[];
    const older = this.db.prepare("SELECT 1 FROM messages WHERE session_id = ? AND seq < ? LIMIT 1").get(sessionId, from);
    return { messages: rows.map((r) => JSON.parse(r.doc) as ChatMessage), hasMore: !!older };
  }
  async around(sessionId: string, id: string, q: { before: number; after: number }) {
    const seq = this.seqOf(sessionId, id);
    if (seq === undefined) return null;
    const before = this.db.prepare("SELECT doc FROM messages WHERE session_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?").all(sessionId, seq, q.before) as { doc: string }[];
    const after = this.db.prepare("SELECT doc FROM messages WHERE session_id = ? AND seq >= ? ORDER BY seq LIMIT ?").all(sessionId, seq, q.after + 1) as { doc: string }[];
    return [...before.reverse(), ...after].map((r) => JSON.parse(r.doc) as ChatMessage);
  }
  async search(q: { terms: string[]; sessionIds: string[]; limit: number }) {
    const terms = q.terms.map((t) => t.trim()).filter(Boolean);
    if (!terms.length || !q.sessionIds.length) return [];
    // 3 文字以上は trigram の索引で探す。短い語は索引を使えないので、文字を順に見る
    const long = terms.filter((t) => [...t].length >= 3);
    const short = terms.filter((t) => [...t].length < 3);
    const where = ["m.session_id IN (SELECT value FROM json_each(?))"];
    const args: (string | number)[] = [JSON.stringify(q.sessionIds)];
    if (long.length) {
      where.push("s.text MATCH ?");
      args.push(long.map((t) => `"${t.replaceAll('"', '""')}"`).join(" AND "));
    }
    for (const t of short) {
      where.push("instr(lower(s.text), lower(?)) > 0");
      args.push(t);
    }
    args.push(q.limit);
    const rows = this.db
      .prepare(`SELECT m.doc FROM message_search s JOIN messages m ON m.seq = s.rowid WHERE ${where.join(" AND ")} ORDER BY m.seq DESC LIMIT ?`)
      .all(...args) as { doc: string }[];
    return rows.map((r) => JSON.parse(r.doc) as ChatMessage);
  }
  async deleteBySession(sessionId: string): Promise<void> {
    this.db.exec("BEGIN");
    try {
      this.db.prepare("DELETE FROM messages WHERE session_id = ?").run(sessionId);
      this.db.prepare("DELETE FROM tool_outputs WHERE session_id = ?").run(sessionId);
      this.db.prepare("DELETE FROM tool_files WHERE session_id = ?").run(sessionId);
      this.db.prepare("DELETE FROM app_views WHERE session_id = ?").run(sessionId);
      this.db.prepare("DELETE FROM tool_approvals WHERE session_id = ?").run(sessionId);
      this.db.prepare("DELETE FROM open_questions WHERE json_extract(doc, '$.sessionId') = ?").run(sessionId);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
}

class SqliteAppViewRepo implements AppViewRepo {
  constructor(private readonly db: DatabaseSync) {}
  async save(v: AppView): Promise<void> {
    this.db.prepare("INSERT INTO app_views(id, session_id, doc) VALUES (?, ?, ?)").run(v.id, v.sessionId, JSON.stringify(v));
  }
  async get(id: string): Promise<AppView | null> {
    const r = this.db.prepare("SELECT doc FROM app_views WHERE id = ?").get(id) as { doc: string } | undefined;
    return r ? JSON.parse(r.doc) : null;
  }
}

class SqliteToolOutputRepo implements ToolOutputRepo {
  constructor(private readonly db: DatabaseSync) {}
  async save(o: ToolOutput): Promise<void> {
    this.db.prepare("INSERT INTO tool_outputs(id, session_id, text, created_at) VALUES (?, ?, ?, ?)").run(o.id, o.sessionId, o.text, o.createdAt);
  }
  async get(id: string): Promise<ToolOutput | null> {
    const r = this.db.prepare("SELECT id, session_id AS sessionId, text, created_at AS createdAt FROM tool_outputs WHERE id = ?").get(id);
    return r ? ({ ...r } as unknown as ToolOutput) : null;
  }
}

class SqliteToolFileRepo implements ToolFileRepo {
  constructor(private readonly db: DatabaseSync) {}
  async save(f: ToolFile): Promise<void> {
    this.db.prepare("INSERT INTO tool_files(id, session_id, name, mime_type, data, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(f.id, f.sessionId, f.name, f.mimeType, f.data, f.createdAt);
  }
  async get(id: string): Promise<ToolFile | null> {
    const r = this.db.prepare("SELECT id, session_id AS sessionId, name, mime_type AS mimeType, data, created_at AS createdAt FROM tool_files WHERE id = ?").get(id);
    return r ? ({ ...r } as unknown as ToolFile) : null;
  }
}

class SqliteApprovalRepo implements ToolApprovalRepo {
  constructor(private readonly db: DatabaseSync) {}
  async save(a: ToolApproval): Promise<void> {
    this.db.prepare("INSERT INTO tool_approvals(id, session_id, status, doc) VALUES (?, ?, ?, ?)").run(a.id, a.sessionId, a.status, JSON.stringify(a));
  }
  async get(id: string): Promise<ToolApproval | null> {
    const r = this.db.prepare("SELECT doc FROM tool_approvals WHERE id = ?").get(id) as { doc: string } | undefined;
    return r ? JSON.parse(r.doc) : null;
  }
  async listPending(): Promise<ToolApproval[]> {
    return (this.db.prepare("SELECT doc FROM tool_approvals WHERE status = 'pending' ORDER BY seq").all() as { doc: string }[]).map((r) => JSON.parse(r.doc));
  }
  async settle(id: string, patch: Parameters<ToolApprovalRepo["settle"]>[1]): Promise<ToolApproval | null> {
    const r = this.db
      .prepare("UPDATE tool_approvals SET status = ?, doc = json_patch(doc, ?) WHERE id = ? AND status = 'pending' RETURNING doc")
      .get(patch.status, JSON.stringify(patch), id) as { doc: string } | undefined;
    return r ? JSON.parse(r.doc) : null;
  }
  async summarize(id: string, summary: ApprovalSummary): Promise<ToolApproval | null> {
    const r = this.db
      .prepare("UPDATE tool_approvals SET doc = json_set(doc, '$.summary', json(?)) WHERE id = ? AND status = 'pending' RETURNING doc")
      .get(JSON.stringify(summary), id) as { doc: string } | undefined;
    return r ? JSON.parse(r.doc) : null;
  }
}

class SqliteInboxRepo implements InboxRepo {
  constructor(private readonly db: DatabaseSync) {}
  private parse(rows: unknown[]): InboxItem[] {
    return (rows as { doc: string }[]).map((r) => JSON.parse(r.doc));
  }
  async save(items: InboxItem[]): Promise<void> {
    const stmt = this.db.prepare(
      "INSERT INTO inbox(id, agent_id, chain_id, status, doc) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET status = excluded.status, doc = excluded.doc",
    );
    this.db.exec("BEGIN");
    try {
      for (const i of items) stmt.run(i.id, i.agentId, i.chainId, i.status, JSON.stringify(i));
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  async get(id: string): Promise<InboxItem | null> {
    return this.parse(this.db.prepare("SELECT doc FROM inbox WHERE id = ?").all(id))[0] ?? null;
  }
  async listOpen(agentId?: string): Promise<InboxItem[]> {
    const open = "status IN ('queued', 'running')";
    return this.parse(
      agentId === undefined
        ? this.db.prepare(`SELECT doc FROM inbox WHERE ${open} ORDER BY seq`).all()
        : this.db.prepare(`SELECT doc FROM inbox WHERE agent_id = ? AND ${open} ORDER BY seq`).all(agentId),
    );
  }
  async listByChain(chainId: string): Promise<InboxItem[]> {
    return this.parse(this.db.prepare("SELECT doc FROM inbox WHERE chain_id = ? ORDER BY seq").all(chainId));
  }
  async deleteByAgent(agentId: string): Promise<void> {
    this.db.prepare("DELETE FROM inbox WHERE agent_id = ?").run(agentId);
  }
}

class SqliteMemoryRepo implements MemoryRepo {
  constructor(private readonly db: DatabaseSync) {}
  async listItems(agentId: string, status?: MemoryItem["status"]): Promise<MemoryItem[]> {
    const rows = status
      ? this.db.prepare("SELECT doc FROM memory_items WHERE agent_id = ? AND status = ? ORDER BY seq").all(agentId, status)
      : this.db.prepare("SELECT doc FROM memory_items WHERE agent_id = ? ORDER BY seq").all(agentId);
    return (rows as { doc: string }[]).map((r) => JSON.parse(r.doc));
  }
  async listRevisions(agentId: string): Promise<MemoryRevision[]> {
    return (this.db.prepare("SELECT doc FROM memory_revisions WHERE agent_id = ? ORDER BY seq DESC").all(agentId) as { doc: string }[]).map((r) => JSON.parse(r.doc));
  }
  async apply(c: Parameters<MemoryRepo["apply"]>[0]): Promise<void> {
    this.db.exec("BEGIN");
    try {
      const item = this.db.prepare(
        "INSERT INTO memory_items(id, agent_id, status, doc) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET status = excluded.status, doc = excluded.doc",
      );
      for (const i of c.items) item.run(i.id, i.agentId, i.status, JSON.stringify(i));
      if (c.revision) {
        this.db.prepare("INSERT INTO memory_revisions(id, agent_id, doc) VALUES (?, ?, ?)").run(c.revision.id, c.agentId, JSON.stringify(c.revision));
        this.db
          .prepare("DELETE FROM memory_revisions WHERE agent_id = ? AND seq NOT IN (SELECT seq FROM memory_revisions WHERE agent_id = ? ORDER BY seq DESC LIMIT ?)")
          .run(c.agentId, c.agentId, MAX_MEMORY_REVISIONS);
      }
      if (c.context) {
        const { sessionId, ...context } = c.context;
        this.db.prepare("UPDATE sessions SET doc = json_set(doc, '$.context', json(?)) WHERE id = ?").run(JSON.stringify(context), sessionId);
      }
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  async deleteByAgent(agentId: string): Promise<void> {
    this.db.prepare("DELETE FROM memory_items WHERE agent_id = ?").run(agentId);
    this.db.prepare("DELETE FROM memory_revisions WHERE agent_id = ?").run(agentId);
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

class SqlitePluginKvRepo implements PluginKvRepo {
  constructor(private readonly db: DatabaseSync) {}
  async get(pluginId: string, key: string): Promise<PluginKvEntry | undefined> {
    const r = this.db.prepare("SELECT key, value, updated_at FROM plugin_kv WHERE plugin_id = ? AND key = ?").get(pluginId, key) as
      | { key: string; value: string; updated_at: string }
      | undefined;
    return r ? { key: r.key, value: JSON.parse(r.value), updatedAt: r.updated_at } : undefined;
  }
  async set(pluginId: string, key: string, value: unknown, updatedAt: string): Promise<void> {
    this.db
      .prepare("INSERT INTO plugin_kv(plugin_id, key, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(plugin_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
      .run(pluginId, key, JSON.stringify(value), updatedAt);
  }
  async delete(pluginId: string, key: string): Promise<boolean> {
    return Number(this.db.prepare("DELETE FROM plugin_kv WHERE plugin_id = ? AND key = ?").run(pluginId, key).changes) > 0;
  }
  async list(pluginId: string, prefix?: string): Promise<PluginKvEntry[]> {
    const rows = prefix
      ? (this.db.prepare("SELECT key, value, updated_at FROM plugin_kv WHERE plugin_id = ? AND key >= ? AND key < ? ORDER BY key").all(pluginId, prefix, `${prefix}\uffff`) as {
          key: string;
          value: string;
          updated_at: string;
        }[])
      : (this.db.prepare("SELECT key, value, updated_at FROM plugin_kv WHERE plugin_id = ? ORDER BY key").all(pluginId) as { key: string; value: string; updated_at: string }[]);
    return rows.map((r) => ({ key: r.key, value: JSON.parse(r.value), updatedAt: r.updated_at }));
  }
}

class SqlitePluginDedupeRepo implements PluginDedupeRepo {
  constructor(private readonly db: DatabaseSync) {}
  async claim(pluginId: string, botId: string, dedupeKey: string, expiresAt: string, now: string): Promise<boolean> {
    this.db.exec("BEGIN");
    try {
      this.db.prepare("DELETE FROM plugin_dedupe WHERE plugin_id = ? AND bot_id = ? AND dedupe_key = ? AND expires_at <= ?").run(pluginId, botId, dedupeKey, now);
      const r = this.db.prepare("INSERT OR IGNORE INTO plugin_dedupe(plugin_id, bot_id, dedupe_key, expires_at) VALUES (?, ?, ?, ?)").run(pluginId, botId, dedupeKey, expiresAt);
      this.db.exec("COMMIT");
      return Number(r.changes) > 0;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  async release(pluginId: string, botId: string, dedupeKey: string): Promise<void> {
    this.db.prepare("DELETE FROM plugin_dedupe WHERE plugin_id = ? AND bot_id = ? AND dedupe_key = ?").run(pluginId, botId, dedupeKey);
  }
  async purge(now: string): Promise<void> {
    this.db.prepare("DELETE FROM plugin_dedupe WHERE expires_at <= ?").run(now);
  }
}

export function createSqliteStores(db: DatabaseSync, secretKey: Buffer): Stores {
  return {
    providers: new DocRepo<ProviderConfig>(db, "providers"),
    models: new DocRepo<ModelConfig>(db, "models"),
    agents: new DocRepo<AgentProfile>(db, "agents"),
    groups: new DocRepo<BotGroup>(db, "groups"),
    toolProviders: new DocRepo<ToolProviderConfig>(db, "tool_providers"),
    subscriptions: new DocRepo<Subscription>(db, "subscriptions"),
    remoteTasks: new DocRepo<RemoteTask>(db, "remote_tasks"),
    pushDevices: new DocRepo<PushDevice>(db, "push_devices"),
    schedules: new SqliteScheduleRepo(db),
    toolOutputs: new SqliteToolOutputRepo(db),
    toolFiles: new SqliteToolFileRepo(db),
    appViews: new SqliteAppViewRepo(db),
    approvals: new SqliteApprovalRepo(db),
    openQuestions: new DocRepo<OpenQuestion>(db, "open_questions"),
    shares: new DocRepo<Share>(db, "shares"),
    sessions: new SqliteSessionRepo(db),
    messages: new SqliteMessageRepo(db),
    inbox: new SqliteInboxRepo(db),
    memory: new SqliteMemoryRepo(db),
    settings: new SqliteSettingsRepo(db),
    secrets: new SqliteSecretStore(db, secretKey),
    pluginKv: new SqlitePluginKvRepo(db),
    pluginDedupe: new SqlitePluginDedupeRepo(db),
  };
}
