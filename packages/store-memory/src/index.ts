import type { ApprovalSummary, AppView, AppViewRepo, BotGroup, ChatMessage, InboxItem, InboxRepo, MemoryItem, MemoryRepo as BotMemoryRepo, MemoryRevision, MessageRepo, OpenQuestion, PluginDedupeRepo, PluginKvEntry, PluginKvRepo, Repository, Schedule, ScheduleRepo, ScheduleRun, SecretStore, Session, SessionRepo, Settings, SettingsRepo, Stores, ToolApproval, ToolApprovalRepo, ToolFile, ToolFileRepo, ToolOutput, ToolOutputRepo } from "@karakuri/core";

import { MAIN_GROUP_ID, MAX_MEMORY_REVISIONS, MAX_SCHEDULE_RUNS } from "@karakuri/core";

const clone = <T>(v: T): T => structuredClone(v);

class MemoryRepo<T extends { id: string }> implements Repository<T> {
  protected readonly items = new Map<string, T>();
  async list() {
    return [...this.items.values()].map(clone).sort((a, b) => a.id.localeCompare(b.id));
  }
  async get(id: string) {
    const v = this.items.get(id);
    return v ? clone(v) : null;
  }
  async upsert(value: T) {
    this.items.set(value.id, clone(value));
    return value;
  }
  async delete(id: string) {
    return this.items.delete(id);
  }
}

class MemoryScheduleRepo extends MemoryRepo<Schedule> implements ScheduleRepo {
  private runs: ScheduleRun[] = [];
  async begin(s: Schedule, r: ScheduleRun) {
    this.items.set(s.id, clone(s));
    this.runs.push(clone(r));
    const keep = new Set(this.runs.filter((x) => x.scheduleId === s.id).slice(-MAX_SCHEDULE_RUNS));
    this.runs = this.runs.filter((x) => x.scheduleId !== s.id || keep.has(x));
  }
  async saveRun(r: ScheduleRun) {
    this.runs = this.runs.map((x) => (x.id === r.id ? clone(r) : x));
  }
  async listRuns(scheduleId: string, limit = MAX_SCHEDULE_RUNS) {
    return this.runs.filter((r) => r.scheduleId === scheduleId).map(clone).reverse().slice(0, limit);
  }
  async listOpenRuns() {
    return this.runs.filter((r) => r.status === "script" || r.status === "delivering").map(clone);
  }
  async deleteRun(id: string) {
    this.runs = this.runs.filter((r) => r.id !== id);
  }
  override async delete(id: string) {
    this.runs = this.runs.filter((r) => r.scheduleId !== id);
    return super.delete(id);
  }
}

class MemorySessionRepo extends MemoryRepo<Session> implements SessionRepo {
  override async list() {
    return [...this.items.values()].map(clone).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  async patch(id: string, patch: Partial<Session>) {
    const cur = this.items.get(id);
    if (!cur) return null;
    const next: Session = { ...cur, ...clone(patch) };
    for (const k of Object.keys(next) as (keyof Session)[]) if (next[k] === undefined) delete next[k];
    this.items.set(id, next);
    return clone(next);
  }
  async listByAgent(agentId: string) {
    return (await this.list()).filter((s) => s.agentId === agentId);
  }
}

class MemoryToolFileRepo implements ToolFileRepo {
  private readonly items = new Map<string, ToolFile>();
  async save(f: ToolFile) {
    this.items.set(f.id, clone(f));
  }
  async get(id: string) {
    const v = this.items.get(id);
    return v ? clone(v) : null;
  }
  deleteBySession(sessionId: string) {
    for (const f of [...this.items.values()]) if (f.sessionId === sessionId) this.items.delete(f.id);
  }
}

class MemoryToolOutputRepo implements ToolOutputRepo {
  private readonly items = new Map<string, ToolOutput>();
  async save(o: ToolOutput) {
    this.items.set(o.id, clone(o));
  }
  async get(id: string) {
    const v = this.items.get(id);
    return v ? clone(v) : null;
  }
  deleteBySession(sessionId: string) {
    for (const o of [...this.items.values()]) if (o.sessionId === sessionId) this.items.delete(o.id);
  }
}

class MemoryAppViewRepo implements AppViewRepo {
  private readonly items = new Map<string, AppView>();
  async save(v: AppView) {
    this.items.set(v.id, clone(v));
  }
  async get(id: string) {
    const v = this.items.get(id);
    return v ? clone(v) : null;
  }
  deleteBySession(sessionId: string) {
    for (const v of [...this.items.values()]) if (v.sessionId === sessionId) this.items.delete(v.id);
  }
}

class MemoryApprovalRepo implements ToolApprovalRepo {
  private readonly items = new Map<string, ToolApproval>();
  async save(a: ToolApproval) {
    this.items.set(a.id, clone(a));
  }
  async get(id: string) {
    const v = this.items.get(id);
    return v ? clone(v) : null;
  }
  async listPending() {
    return [...this.items.values()].filter((a) => a.status === "pending").map(clone);
  }
  async settle(id: string, patch: Parameters<ToolApprovalRepo["settle"]>[1]) {
    const cur = this.items.get(id);
    if (cur?.status !== "pending") return null;
    const next = { ...cur, ...patch };
    this.items.set(id, next);
    return clone(next);
  }
  async summarize(id: string, summary: ApprovalSummary) {
    const cur = this.items.get(id);
    if (cur?.status !== "pending") return null;
    const next = { ...cur, summary };
    this.items.set(id, next);
    return clone(next);
  }
  deleteBySession(sessionId: string) {
    for (const a of [...this.items.values()]) if (a.sessionId === sessionId) this.items.delete(a.id);
  }
}

class MemoryMessageRepo implements MessageRepo {
  constructor(
    private readonly outputs: MemoryToolOutputRepo,
    private readonly approvals: MemoryApprovalRepo,
    private readonly files: MemoryToolFileRepo,
    private readonly appViews: MemoryAppViewRepo,
    private readonly openQuestions: Repository<OpenQuestion>,
  ) {}
  private readonly items: ChatMessage[] = [];
  async append(messages: ChatMessage[]) {
    for (const m of messages) {
      const i = this.items.findIndex((x) => x.id === m.id);
      if (i >= 0) this.items[i] = clone(m);
      else this.items.push(clone(m));
    }
  }
  async get(id: string) {
    const m = this.items.find((x) => x.id === id);
    return m ? clone(m) : null;
  }
  async delete(id: string) {
    const i = this.items.findIndex((x) => x.id === id);
    if (i >= 0) this.items.splice(i, 1);
  }
  async listBySession(sessionId: string) {
    return this.items.filter((m) => m.sessionId === sessionId).map(clone);
  }
  async page(sessionId: string, q: { limit: number; before?: string }) {
    let all = await this.listBySession(sessionId);
    if (q.before) {
      const i = all.findIndex((m) => m.id === q.before);
      if (i < 0) return null;
      all = all.slice(0, i);
    }
    return { messages: all.slice(-q.limit), hasMore: all.length > q.limit };
  }
  async pageThrough(sessionId: string, q: { through: string; limit: number; context: number }) {
    const all = await this.listBySession(sessionId);
    const i = all.findIndex((m) => m.id === q.through);
    if (i < 0) return null;
    const from = Math.max(0, Math.min(i - q.context, all.length - q.limit));
    return { messages: all.slice(from), hasMore: from > 0 };
  }
  async around(sessionId: string, id: string, q: { before: number; after: number }) {
    const all = await this.listBySession(sessionId);
    const i = all.findIndex((m) => m.id === id);
    return i < 0 ? null : all.slice(Math.max(0, i - q.before), i + q.after + 1);
  }
  async search(q: { terms: string[]; sessionIds: string[]; limit: number }) {
    const terms = q.terms.map((t) => t.trim().toLowerCase()).filter(Boolean);
    if (!terms.length) return [];
    const sessions = new Set(q.sessionIds);
    const text = (m: ChatMessage) =>
      m.role === "tool" ? "" : m.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n").toLowerCase();
    return this.items
      .filter((m) => sessions.has(m.sessionId) && terms.every((t) => text(m).includes(t)))
      .reverse()
      .slice(0, q.limit)
      .map(clone);
  }
  async deleteBySession(sessionId: string) {
    for (let i = this.items.length - 1; i >= 0; i--) if (this.items[i]!.sessionId === sessionId) this.items.splice(i, 1);
    this.outputs.deleteBySession(sessionId);
    this.files.deleteBySession(sessionId);
    this.approvals.deleteBySession(sessionId);
    for (const q of await this.openQuestions.list()) if (q.sessionId === sessionId) await this.openQuestions.delete(q.id);
  }
}

class MemoryInboxRepo implements InboxRepo {
  private readonly items = new Map<string, InboxItem>();
  async save(items: InboxItem[]) {
    for (const i of items) this.items.set(i.id, clone(i));
  }
  async get(id: string) {
    const v = this.items.get(id);
    return v ? clone(v) : null;
  }
  async listOpen(agentId?: string) {
    return [...this.items.values()]
      .filter((i) => (i.status === "queued" || i.status === "running") && (agentId === undefined || i.agentId === agentId))
      .map(clone);
  }
  async listByChain(chainId: string) {
    return [...this.items.values()].filter((i) => i.chainId === chainId).map(clone);
  }
  async deleteByAgent(agentId: string) {
    for (const i of [...this.items.values()]) if (i.agentId === agentId) this.items.delete(i.id);
  }
}

class MemoryBotMemoryRepo implements BotMemoryRepo {
  private readonly items = new Map<string, MemoryItem>();
  private revisions: MemoryRevision[] = [];
  constructor(private readonly sessions: SessionRepo) {}
  async listItems(agentId: string, status?: MemoryItem["status"]) {
    return [...this.items.values()].filter((i) => i.agentId === agentId && (!status || i.status === status)).map(clone);
  }
  async listRevisions(agentId: string) {
    return this.revisions.filter((r) => r.agentId === agentId).map(clone).reverse();
  }
  async apply(c: Parameters<BotMemoryRepo["apply"]>[0]) {
    for (const i of c.items) this.items.set(i.id, clone(i));
    if (c.revision) {
      this.revisions.push(clone(c.revision));
      const keep = new Set(this.revisions.filter((r) => r.agentId === c.agentId).slice(-MAX_MEMORY_REVISIONS));
      this.revisions = this.revisions.filter((r) => r.agentId !== c.agentId || keep.has(r));
    }
    if (c.context) {
      const { sessionId, ...context } = c.context;
      const s = await this.sessions.get(sessionId);
      if (s) await this.sessions.upsert({ ...s, context });
    }
  }
  async deleteByAgent(agentId: string) {
    for (const i of [...this.items.values()]) if (i.agentId === agentId) this.items.delete(i.id);
    this.revisions = this.revisions.filter((r) => r.agentId !== agentId);
  }
}

class MemorySettingsRepo implements SettingsRepo {
  private value: Settings = {};
  async get() {
    return clone(this.value);
  }
  async update(patch: Partial<Settings>) {
    const next: Settings = { ...this.value, ...patch };
    for (const k of Object.keys(next) as (keyof Settings)[]) if (next[k] === undefined) delete next[k];
    this.value = next;
    return clone(next);
  }
}

class MemorySecretStore implements SecretStore {
  private readonly items = new Map<string, string>();
  async get(ref: string) {
    return this.items.get(ref);
  }
  async set(ref: string, value: string) {
    this.items.set(ref, value);
  }
  async delete(ref: string) {
    this.items.delete(ref);
  }
  async has(ref: string) {
    return this.items.has(ref);
  }
}

class MemoryPluginKvRepo implements PluginKvRepo {
  private readonly items = new Map<string, Map<string, PluginKvEntry>>();
  async get(pluginId: string, key: string) {
    const v = this.items.get(pluginId)?.get(key);
    return v ? clone(v) : undefined;
  }
  async set(pluginId: string, key: string, value: unknown, updatedAt: string) {
    let m = this.items.get(pluginId);
    if (!m) {
      m = new Map();
      this.items.set(pluginId, m);
    }
    m.set(key, { key, value: clone(value), updatedAt });
  }
  async delete(pluginId: string, key: string) {
    return this.items.get(pluginId)?.delete(key) ?? false;
  }
  async list(pluginId: string, prefix?: string) {
    const m = this.items.get(pluginId);
    if (!m) return [];
    return [...m.values()]
      .filter((e) => !prefix || e.key.startsWith(prefix))
      .sort((a, b) => a.key.localeCompare(b.key))
      .map(clone);
  }
}

class MemoryPluginDedupeRepo implements PluginDedupeRepo {
  private readonly items = new Map<string, string>();
  async claim(pluginId: string, botId: string, dedupeKey: string, expiresAt: string, now: string) {
    const k = `${pluginId}\0${botId}\0${dedupeKey}`;
    const cur = this.items.get(k);
    if (cur && cur > now) return false;
    this.items.set(k, expiresAt);
    return true;
  }
  async release(pluginId: string, botId: string, dedupeKey: string) {
    this.items.delete(`${pluginId}\0${botId}\0${dedupeKey}`);
  }
  async purge(now: string) {
    for (const [k, exp] of this.items) if (exp <= now) this.items.delete(k);
  }
}

export function createMemoryStores(): Stores {
  const groups = new MemoryRepo<BotGroup>();
  void groups.upsert({ id: MAIN_GROUP_ID, name: "メイン", order: 0, createdAt: new Date().toISOString() });
  const sessions = new MemorySessionRepo();
  const toolOutputs = new MemoryToolOutputRepo();
  const toolFiles = new MemoryToolFileRepo();
  const approvals = new MemoryApprovalRepo();
  const appViews = new MemoryAppViewRepo();
  const openQuestions = new MemoryRepo<OpenQuestion>();
  return {
    providers: new MemoryRepo(),
    models: new MemoryRepo(),
    agents: new MemoryRepo(),
    groups,
    toolProviders: new MemoryRepo(),
    subscriptions: new MemoryRepo(),
    remoteTasks: new MemoryRepo(),
    pushDevices: new MemoryRepo(),
    schedules: new MemoryScheduleRepo(),
    toolOutputs,
    toolFiles,
    appViews,
    approvals,
    openQuestions,
    shares: new MemoryRepo(),
    sessions,
    memory: new MemoryBotMemoryRepo(sessions),
    messages: new MemoryMessageRepo(toolOutputs, approvals, toolFiles, appViews, openQuestions),
    inbox: new MemoryInboxRepo(),
    settings: new MemorySettingsRepo(),
    secrets: new MemorySecretStore(),
    pluginKv: new MemoryPluginKvRepo(),
    pluginDedupe: new MemoryPluginDedupeRepo(),
  };
}
