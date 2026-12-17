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
];

const toBlob = (v: Float32Array) => new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
const fromBlob = (b: Uint8Array) => new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));

type Row = { id: number; run_id: string; session_id: string; agent_id: string; seq: number; at: string; external: number; text: string };
const toChunk = (r: Row): ChunkRow => ({ id: r.id, runId: r.run_id, sessionId: r.session_id, agentId: r.agent_id, seq: r.seq, at: r.at, external: r.external === 1, text: r.text });

export class MemoryIndex {
  private readonly db: DatabaseSync;
  /** 検索はメモリ上の総当たりで行う。件数が少ないうちはこれで足りる */
  private readonly vectors = new Map<number, IndexedChunk>();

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

  setMeta(key: string, value: string): void {
    this.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  /** 埋め込みのモデルを変えたときなど。すべて消す */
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

  deleteRun(runId: string): void {
    this.tx(() => {
      this.db.prepare("DELETE FROM chunks WHERE run_id = ?").run(runId);
      this.db.prepare("DELETE FROM runs WHERE run_id = ?").run(runId);
    });
    for (const [id, c] of this.vectors) if (c.runId === runId) this.vectors.delete(id);
  }

  deleteSession(sessionId: string): void {
    this.tx(() => {
      this.db.prepare("DELETE FROM chunks WHERE session_id = ?").run(sessionId);
      this.db.prepare("DELETE FROM runs WHERE session_id = ?").run(sessionId);
    });
    for (const [id, c] of this.vectors) if (c.sessionId === sessionId) this.vectors.delete(id);
  }

  sessionIds(): string[] {
    return (this.db.prepare("SELECT DISTINCT session_id FROM runs").all() as { session_id: string }[]).map((r) => r.session_id);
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
