// 長期記憶の索引。本体の DB とは別のファイルに置く。索引なので、消しても会話から作り直せる
import { DatabaseSync } from "node:sqlite";

export interface ChunkRow {
  id: number;
  runId: string;
  sessionId: string;
  agentId: string;
  seq: number;
  at: string;
  external: boolean;
  text: string;
}

export interface IndexedChunk extends ChunkRow {
  vector: Float32Array;
}

export interface NewChunk {
  seq: number;
  text: string;
  vector: Float32Array;
}

const MIGRATIONS = [
  `
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE runs (run_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, agent_id TEXT NOT NULL, at TEXT NOT NULL, indexed_at TEXT NOT NULL);
  CREATE INDEX runs_session ON runs(session_id);
  CREATE TABLE chunks (id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL, session_id TEXT NOT NULL, agent_id TEXT NOT NULL, seq INTEGER NOT NULL, at TEXT NOT NULL, external INTEGER NOT NULL, text TEXT NOT NULL, vector BLOB NOT NULL);
  CREATE INDEX chunks_run ON chunks(run_id);
  CREATE INDEX chunks_session ON chunks(session_id);
  `,
  // 2 段目：取り込み
  `
  CREATE TABLE episodes (run_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, agent_id TEXT NOT NULL, at TEXT NOT NULL, summary TEXT NOT NULL, decisions TEXT NOT NULL, open_items TEXT NOT NULL, created_at TEXT NOT NULL, vector BLOB NOT NULL);
  CREATE INDEX episodes_session ON episodes(session_id);
  CREATE TABLE facts (
    id TEXT PRIMARY KEY, scope TEXT NOT NULL, agent_id TEXT NOT NULL, text TEXT NOT NULL, kind TEXT NOT NULL, quote TEXT NOT NULL,
    source_message_id TEXT NOT NULL, source_run_id TEXT NOT NULL, source_session_id TEXT NOT NULL,
    valid_from TEXT NOT NULL, valid_until TEXT, superseded_by TEXT, depends_on TEXT NOT NULL, confidence REAL NOT NULL,
    recall_count INTEGER NOT NULL DEFAULT 0, last_recalled_at TEXT, confirmed_at TEXT, edited_by_user TEXT, created_at TEXT NOT NULL, vector BLOB NOT NULL
  );
  CREATE INDEX facts_session ON facts(source_session_id);
  CREATE INDEX facts_run ON facts(source_run_id);
  CREATE TABLE entities (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL);
  CREATE TABLE entity_aliases (alias TEXT PRIMARY KEY, entity_id TEXT NOT NULL);
  CREATE TABLE entity_links (entity_id TEXT NOT NULL, target_kind TEXT NOT NULL, target_id TEXT NOT NULL, PRIMARY KEY (entity_id, target_kind, target_id));
  CREATE INDEX entity_links_target ON entity_links(target_kind, target_id);
  CREATE TABLE forgotten (quote_key TEXT PRIMARY KEY, at TEXT NOT NULL);
  CREATE TABLE ingested (run_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, at TEXT NOT NULL);
  `,
  `ALTER TABLE facts ADD COLUMN forgotten_at TEXT;`,
];

export interface Episode {
  runId: string;
  sessionId: string;
  agentId: string;
  at: string;
  summary: string;
  decisions: string[];
  openItems: string[];
  vector: Float32Array;
}

export interface Fact {
  id: string;
  /** user は全 Bot で共有。agent は agentId の Bot だけのもの（agentId は、どちらでも作った Bot） */
  scope: "user" | "agent";
  agentId: string;
  text: string;
  kind: string;
  quote: string;
  sourceMessageId: string;
  sourceRunId: string;
  sourceSessionId: string;
  validFrom: string;
  validUntil?: string;
  supersededBy?: string;
  dependsOn: string[];
  confidence: number;
  recallCount: number;
  lastRecalledAt?: string;
  confirmedAt?: string;
  editedByUser?: string;
  /** ユーザーが忘れさせた日時。validUntil も同じ日時になる */
  forgottenAt?: string;
  createdAt: string;
  vector: Float32Array;
}

type FactRow = {
  id: string; scope: string; agent_id: string; text: string; kind: string; quote: string; source_message_id: string; source_run_id: string; source_session_id: string;
  valid_from: string; valid_until: string | null; superseded_by: string | null; depends_on: string; confidence: number; recall_count: number;
  last_recalled_at: string | null; confirmed_at: string | null; edited_by_user: string | null; forgotten_at: string | null; created_at: string; vector: Uint8Array;
};
const toFact = (r: FactRow): Fact => ({
  id: r.id, scope: r.scope === "agent" ? "agent" : "user", agentId: r.agent_id, text: r.text, kind: r.kind, quote: r.quote,
  sourceMessageId: r.source_message_id, sourceRunId: r.source_run_id, sourceSessionId: r.source_session_id, validFrom: r.valid_from,
  ...(r.valid_until ? { validUntil: r.valid_until } : {}), ...(r.superseded_by ? { supersededBy: r.superseded_by } : {}),
  dependsOn: JSON.parse(r.depends_on) as string[], confidence: r.confidence, recallCount: r.recall_count,
  ...(r.last_recalled_at ? { lastRecalledAt: r.last_recalled_at } : {}), ...(r.confirmed_at ? { confirmedAt: r.confirmed_at } : {}),
  ...(r.edited_by_user ? { editedByUser: r.edited_by_user } : {}), ...(r.forgotten_at ? { forgottenAt: r.forgotten_at } : {}), createdAt: r.created_at, vector: fromBlob(r.vector),
});

type EpisodeRow = { run_id: string; session_id: string; agent_id: string; at: string; summary: string; decisions: string; open_items: string; vector: Uint8Array };
const toEpisode = (r: EpisodeRow): Episode => ({
  runId: r.run_id, sessionId: r.session_id, agentId: r.agent_id, at: r.at, summary: r.summary,
  decisions: JSON.parse(r.decisions) as string[], openItems: JSON.parse(r.open_items) as string[], vector: fromBlob(r.vector),
});

/** 取り込みの結果。1 回の書き込みでまとめて入れる */
export interface Ingestion {
  run: { runId: string; sessionId: string; agentId: string; at: string };
  episode?: { summary: string; decisions: string[]; openItems: string[]; vector: Float32Array };
  add: Fact[];
  /** 期限を付ける事実 */
  supersede: { id: string; validUntil: string; supersededBy: string }[];
  confirm: { id: string; confidence: number }[];
  entities: { name: string; kind: string; aliases: string[]; links: { kind: "episode" | "fact"; id: string }[] }[];
}

const aliasKey = (s: string) => s.normalize("NFKC").replace(/\s+/g, "").toLowerCase();

const toBlob = (v: Float32Array) => new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
const fromBlob = (b: Uint8Array) => new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));

type Row = { id: number; run_id: string; session_id: string; agent_id: string; seq: number; at: string; external: number; text: string };
const toChunk = (r: Row): ChunkRow => ({ id: r.id, runId: r.run_id, sessionId: r.session_id, agentId: r.agent_id, seq: r.seq, at: r.at, external: r.external === 1, text: r.text });

export class MemoryIndex {
  private readonly db: DatabaseSync;
  /** 検索はメモリ上の総当たりで行う。件数が少ないうちはこれで足りる */
  private readonly vectors = new Map<number, IndexedChunk>();
  private readonly episodeMap = new Map<string, Episode>();
  private readonly factMap = new Map<string, Fact>();

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    const version = (this.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
    for (let v = version; v < MIGRATIONS.length; v++) this.tx(() => {
      this.db.exec(MIGRATIONS[v]!);
      this.db.exec(`PRAGMA user_version = ${v + 1}`);
    });
    for (const r of this.db.prepare("SELECT id, run_id, session_id, agent_id, seq, at, external, text, vector FROM chunks").all() as (Row & { vector: Uint8Array })[]) {
      this.vectors.set(r.id, { ...toChunk(r), vector: fromBlob(r.vector) });
    }
    for (const r of this.db.prepare("SELECT * FROM episodes").all() as EpisodeRow[]) this.episodeMap.set(r.run_id, toEpisode(r));
    for (const r of this.db.prepare("SELECT * FROM facts").all() as FactRow[]) this.factMap.set(r.id, toFact(r));
  }

  private tx<T>(fn: () => T): T {
    this.db.exec("BEGIN");
    try {
      const r = fn();
      this.db.exec("COMMIT");
      return r;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  getMeta(key: string): string | undefined {
    return (this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined)?.value;
  }

  deleteMeta(key: string): void {
    this.db.prepare("DELETE FROM meta WHERE key = ?").run(key);
  }

  setMeta(key: string, value: string): void {
    this.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  /** 埋め込みのモデルを変えたときなど。会話の索引をすべて消す（取り込んだエピソードと事実は残し、埋め込みだけ作り直す） */
  clear(): void {
    this.tx(() => {
      this.db.exec("DELETE FROM chunks; DELETE FROM runs;");
    });
    this.vectors.clear();
  }

  hasRun(runId: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM runs WHERE run_id = ?").get(runId);
  }

  run(runId: string): { sessionId: string; agentId: string; at: string } | undefined {
    const r = this.db.prepare("SELECT session_id, agent_id, at FROM runs WHERE run_id = ?").get(runId) as { session_id: string; agent_id: string; at: string } | undefined;
    return r && { sessionId: r.session_id, agentId: r.agent_id, at: r.at };
  }

  /** その実行の塊を入れ替える */
  putRun(run: { runId: string; sessionId: string; agentId: string; at: string; external: boolean; indexedAt: string }, chunks: NewChunk[]): void {
    const added: IndexedChunk[] = [];
    const removed = this.tx(() => {
      const old = (this.db.prepare("SELECT id FROM chunks WHERE run_id = ?").all(run.runId) as { id: number }[]).map((r) => r.id);
      this.db.prepare("DELETE FROM chunks WHERE run_id = ?").run(run.runId);
      this.db
        .prepare("INSERT INTO runs (run_id, session_id, agent_id, at, indexed_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(run_id) DO UPDATE SET session_id = excluded.session_id, agent_id = excluded.agent_id, at = excluded.at, indexed_at = excluded.indexed_at")
        .run(run.runId, run.sessionId, run.agentId, run.at, run.indexedAt);
      const ins = this.db.prepare("INSERT INTO chunks (run_id, session_id, agent_id, seq, at, external, text, vector) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
      for (const c of chunks) {
        const r = ins.run(run.runId, run.sessionId, run.agentId, c.seq, run.at, run.external ? 1 : 0, c.text, toBlob(c.vector));
        added.push({ id: Number(r.lastInsertRowid), runId: run.runId, sessionId: run.sessionId, agentId: run.agentId, seq: c.seq, at: run.at, external: run.external, text: c.text, vector: c.vector });
      }
      return old;
    });
    for (const id of removed) this.vectors.delete(id);
    for (const c of added) this.vectors.set(c.id, c);
  }

  /** その実行の索引と、そこから取り込んだものを消す */
  deleteRun(runId: string): void {
    this.drop("run_id", "source_run_id", runId, (x) => x.runId === runId, (f) => f.sourceRunId === runId, true);
  }

  /** その会話の索引と、そこから取り込んだものを消す */
  deleteSession(sessionId: string): void {
    this.drop("session_id", "source_session_id", sessionId, (x) => x.sessionId === sessionId, (f) => f.sourceSessionId === sessionId, true);
  }

  /** その実行から取り込んだものだけを消し、取り込み直せるようにする（索引は残す） */
  resetIngestion(runId: string): void {
    // ユーザーが書いた・直した事実（覚えておいて、と言われたものを含む）は、取り込み直しでは消さない
    this.drop("run_id", "source_run_id", runId, (x) => x.runId === runId, (f) => f.sourceRunId === runId && !f.editedByUser, false);
  }

  private drop(col: "run_id" | "session_id", factCol: "source_run_id" | "source_session_id", value: string, match: (x: { runId: string; sessionId: string }) => boolean, factMatch: (f: Fact) => boolean, chunks: boolean): void {
    const gone = [...this.factMap.values()].filter(factMatch).map((f) => f.id);
    const goneSet = new Set(gone);
    const episodes = [...this.episodeMap.values()].filter(match).map((e) => e.runId);
    // 消した事実に置き換えられていた事実は、また成り立つものに戻す（置き換えの根拠が消えたため）
    const revived = [...this.factMap.values()].filter((f) => f.supersededBy && goneSet.has(f.supersededBy) && !goneSet.has(f.id)).map((f) => f.id);
    this.tx(() => {
      if (chunks) {
        this.db.prepare(`DELETE FROM chunks WHERE ${col} = ?`).run(value);
        this.db.prepare(`DELETE FROM runs WHERE ${col} = ?`).run(value);
      }
      this.db.prepare(`DELETE FROM episodes WHERE ${col} = ?`).run(value);
      this.db.prepare(`DELETE FROM ingested WHERE ${col} = ?`).run(value);
      const del = this.db.prepare("DELETE FROM facts WHERE id = ?");
      for (const id of gone) del.run(id);
      const unlink = this.db.prepare("DELETE FROM entity_links WHERE target_kind = ? AND target_id = ?");
      for (const id of gone) unlink.run("fact", id);
      for (const id of episodes) unlink.run("episode", id);
      const revive = this.db.prepare("UPDATE facts SET valid_until = NULL, superseded_by = NULL WHERE id = ?");
      for (const id of revived) revive.run(id);
    });
    if (chunks) for (const [id, c] of this.vectors) if (match(c)) this.vectors.delete(id);
    for (const id of episodes) this.episodeMap.delete(id);
    for (const id of gone) this.factMap.delete(id);
    for (const id of revived) {
      const f = this.factMap.get(id);
      if (f) {
        delete f.validUntil;
        delete f.supersededBy;
      }
    }
  }

  // ── 取り込み ─────────────────────────────────────────

  isIngested(runId: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM ingested WHERE run_id = ?").get(runId);
  }

  /** 索引にあって、まだ取り込んでいない実行。古い順 */
  pendingIngest(): { runId: string; sessionId: string; agentId: string; at: string }[] {
    return (this.db.prepare("SELECT r.run_id, r.session_id, r.agent_id, r.at FROM runs r LEFT JOIN ingested i ON i.run_id = r.run_id WHERE i.run_id IS NULL ORDER BY r.at, r.run_id").all() as { run_id: string; session_id: string; agent_id: string; at: string }[]).map(
      (r) => ({ runId: r.run_id, sessionId: r.session_id, agentId: r.agent_id, at: r.at }),
    );
  }

  /** その実行の取り込みの結果を、まとめて入れる。取り込み済みの印も付ける */
  putIngestion(x: Ingestion, now: string): void {
    const linked: { entityId: string; kind: string; id: string }[] = [];
    this.tx(() => {
      if (x.episode) {
        const e = x.episode;
        this.db
          .prepare("INSERT OR REPLACE INTO episodes (run_id, session_id, agent_id, at, summary, decisions, open_items, created_at, vector) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .run(x.run.runId, x.run.sessionId, x.run.agentId, x.run.at, e.summary, JSON.stringify(e.decisions), JSON.stringify(e.openItems), now, toBlob(e.vector));
      }
      const ins = this.db.prepare(
        "INSERT INTO facts (id, scope, agent_id, text, kind, quote, source_message_id, source_run_id, source_session_id, valid_from, depends_on, confidence, created_at, vector) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      );
      for (const f of x.add) ins.run(f.id, f.scope, f.agentId, f.text, f.kind, f.quote, f.sourceMessageId, f.sourceRunId, f.sourceSessionId, f.validFrom, JSON.stringify(f.dependsOn), f.confidence, f.createdAt, toBlob(f.vector));
      const sup = this.db.prepare("UPDATE facts SET valid_until = ?, superseded_by = ? WHERE id = ? AND valid_until IS NULL");
      for (const s of x.supersede) sup.run(s.validUntil, s.supersededBy, s.id);
      const conf = this.db.prepare("UPDATE facts SET confidence = MAX(confidence, ?), confirmed_at = ? WHERE id = ?");
      for (const c of x.confirm) conf.run(c.confidence, now, c.id);
      for (const e of x.entities) {
        const keys = [e.name, ...e.aliases].map(aliasKey).filter(Boolean);
        let id = keys.map((k) => (this.db.prepare("SELECT entity_id FROM entity_aliases WHERE alias = ?").get(k) as { entity_id: string } | undefined)?.entity_id).find(Boolean);
        if (!id) {
          id = `ent_${x.run.runId}_${aliasKey(e.name)}`;
          this.db.prepare("INSERT OR IGNORE INTO entities (id, name, kind) VALUES (?, ?, ?)").run(id, e.name, e.kind);
        }
        const alias = this.db.prepare("INSERT OR IGNORE INTO entity_aliases (alias, entity_id) VALUES (?, ?)");
        for (const k of keys) alias.run(k, id);
        const link = this.db.prepare("INSERT OR IGNORE INTO entity_links (entity_id, target_kind, target_id) VALUES (?, ?, ?)");
        for (const l of e.links) {
          link.run(id, l.kind, l.id);
          linked.push({ entityId: id, kind: l.kind, id: l.id });
        }
      }
      this.db.prepare("INSERT OR REPLACE INTO ingested (run_id, session_id, at) VALUES (?, ?, ?)").run(x.run.runId, x.run.sessionId, now);
    });
    if (x.episode) this.episodeMap.set(x.run.runId, { ...x.run, ...x.episode });
    for (const f of x.add) this.factMap.set(f.id, f);
    for (const s of x.supersede) {
      const f = this.factMap.get(s.id);
      if (f && !f.validUntil) Object.assign(f, { validUntil: s.validUntil, supersededBy: s.supersededBy });
    }
    for (const c of x.confirm) {
      const f = this.factMap.get(c.id);
      if (f) Object.assign(f, { confidence: Math.max(f.confidence, c.confidence), confirmedAt: now });
    }
  }

  /** ユーザーが書いた事実（覚えておいて、と言われたもの） */
  addFacts(facts: Fact[]): void {
    const ins = this.db.prepare(
      "INSERT INTO facts (id, scope, agent_id, text, kind, quote, source_message_id, source_run_id, source_session_id, valid_from, depends_on, confidence, edited_by_user, created_at, vector) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    this.tx(() => {
      for (const f of facts) ins.run(f.id, f.scope, f.agentId, f.text, f.kind, f.quote, f.sourceMessageId, f.sourceRunId, f.sourceSessionId, f.validFrom, JSON.stringify(f.dependsOn), f.confidence, f.editedByUser ?? null, f.createdAt, toBlob(f.vector));
    });
    for (const f of facts) this.factMap.set(f.id, f);
  }

  /** ユーザーが事実を直す。直した事実は、編集より前の発言では取り込みに置き換えさせない */
  editFact(id: string, text: string, vector: Float32Array, now: string): Fact | undefined {
    const f = this.factMap.get(id);
    if (!f) return undefined;
    // ユーザーが書いたものなので、推測ではない
    this.db.prepare("UPDATE facts SET text = ?, vector = ?, edited_by_user = ?, confidence = 1 WHERE id = ?").run(text, toBlob(vector), now, id);
    Object.assign(f, { text, vector, editedByUser: now, confidence: 1 });
    return f;
  }

  /** 忘れさせる。同じ引用からは、もう事実を作らない */
  forgetFact(id: string, quoteKey: string, now: string): Fact | undefined {
    const f = this.factMap.get(id);
    if (!f || f.validUntil) return undefined;
    this.tx(() => {
      this.db.prepare("UPDATE facts SET valid_until = ?, superseded_by = NULL, forgotten_at = ? WHERE id = ?").run(now, now, id);
      if (quoteKey) this.db.prepare("INSERT OR REPLACE INTO forgotten (quote_key, at) VALUES (?, ?)").run(quoteKey, now);
    });
    delete f.supersededBy;
    Object.assign(f, { validUntil: now, forgottenAt: now });
    return f;
  }

  /** 忘れさせたものを戻す */
  restoreFact(id: string, quoteKey: string): Fact | undefined {
    const f = this.factMap.get(id);
    if (!f?.forgottenAt) return undefined;
    this.tx(() => {
      this.db.prepare("UPDATE facts SET valid_until = NULL, forgotten_at = NULL WHERE id = ?").run(id);
      if (quoteKey) this.db.prepare("DELETE FROM forgotten WHERE quote_key = ?").run(quoteKey);
    });
    delete f.validUntil;
    delete f.forgottenAt;
    return f;
  }

  /** 件数（画面の表示用） */
  counts(): { runs: number; episodes: number; facts: number; pending: number } {
    const n = (sql: string) => (this.db.prepare(sql).get() as { n: number }).n;
    return { runs: n("SELECT COUNT(*) AS n FROM runs"), episodes: this.episodeMap.size, facts: this.currentFacts().length, pending: n("SELECT COUNT(*) AS n FROM runs r LEFT JOIN ingested i ON i.run_id = r.run_id WHERE i.run_id IS NULL") };
  }

  /** 夜の整理で、事実に期限を付ける。もう期限のある事実は変えない */
  retire(list: { id: string; validUntil: string; supersededBy?: string }[]): void {
    const up = this.db.prepare("UPDATE facts SET valid_until = ?, superseded_by = ? WHERE id = ? AND valid_until IS NULL");
    this.tx(() => {
      for (const r of list) up.run(r.validUntil, r.supersededBy ?? null, r.id);
    });
    for (const r of list) {
      const f = this.factMap.get(r.id);
      if (f && !f.validUntil) Object.assign(f, { validUntil: r.validUntil, ...(r.supersededBy ? { supersededBy: r.supersededBy } : {}) });
    }
  }

  /** 取り込むものがなかった実行にも、印を付ける */
  markIngested(run: { runId: string; sessionId: string }, now: string): void {
    this.db.prepare("INSERT OR REPLACE INTO ingested (run_id, session_id, at) VALUES (?, ?, ?)").run(run.runId, run.sessionId, now);
  }

  episode(runId: string): Episode | undefined {
    return this.episodeMap.get(runId);
  }

  episodes(): Iterable<Episode> {
    return this.episodeMap.values();
  }

  /** その会話の、その日時より前の最後のエピソード */
  previousEpisode(sessionId: string, before: string): Episode | undefined {
    let best: Episode | undefined;
    for (const e of this.episodeMap.values()) if (e.sessionId === sessionId && e.at < before && (!best || e.at > best.at)) best = e;
    return best;
  }

  fact(id: string): Fact | undefined {
    return this.factMap.get(id);
  }

  facts(): Iterable<Fact> {
    return this.factMap.values();
  }

  /** 今も成り立つ事実 */
  currentFacts(): Fact[] {
    return [...this.factMap.values()].filter((f) => !f.validUntil);
  }

  /** そのエンティティの名前（別名を含めず、最初に付いた名前） */
  entitiesOf(kind: "episode" | "fact", id: string): string[] {
    return (this.db.prepare("SELECT e.name FROM entity_links l JOIN entities e ON e.id = l.entity_id WHERE l.target_kind = ? AND l.target_id = ? ORDER BY e.name").all(kind, id) as { name: string }[]).map((r) => r.name);
  }

  markRecalled(ids: string[], now: string): void {
    const up = this.db.prepare("UPDATE facts SET recall_count = recall_count + 1, last_recalled_at = ? WHERE id = ?");
    this.tx(() => {
      for (const id of ids) up.run(now, id);
    });
    for (const id of ids) {
      const f = this.factMap.get(id);
      if (f) Object.assign(f, { recallCount: f.recallCount + 1, lastRecalledAt: now });
    }
  }

  isForgotten(quoteKey: string): boolean {
    // 「覚えておいて」の事実は、発言の全体を引用にしているので、その一部を引用にした事実も止める
    return !!this.db.prepare("SELECT 1 FROM forgotten WHERE quote_key = ? OR (length(?) >= 6 AND instr(quote_key, ?) > 0) LIMIT 1").get(quoteKey, quoteKey, quoteKey);
  }

  /** 埋め込みのモデルを変えたとき。エピソードと事実の埋め込みを入れ替える */
  setVectors(kind: "episode" | "fact", vectors: Map<string, Float32Array>): void {
    const up = kind === "episode" ? this.db.prepare("UPDATE episodes SET vector = ? WHERE run_id = ?") : this.db.prepare("UPDATE facts SET vector = ? WHERE id = ?");
    this.tx(() => {
      for (const [id, v] of vectors) up.run(toBlob(v), id);
    });
    for (const [id, v] of vectors) {
      const x = kind === "episode" ? this.episodeMap.get(id) : this.factMap.get(id);
      if (x) x.vector = v;
    }
  }

  sessionIds(): string[] {
    // 埋め込みのモデルを変えた直後は runs が空でも、取り込んだものは残っている
    return (
      this.db.prepare("SELECT session_id FROM runs UNION SELECT session_id FROM episodes UNION SELECT source_session_id FROM facts UNION SELECT session_id FROM ingested").all() as { session_id: string }[]
    ).map((r) => r.session_id);
  }

  chunks(): Iterable<IndexedChunk> {
    return this.vectors.values();
  }

  get size(): number {
    return this.vectors.size;
  }

  close(): void {
    this.db.close();
  }
}
