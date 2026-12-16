// 購読：見張っているリソースが変わったら、ユーザーが書いた指示を Bot の受信箱に入れる
import { invalid, notFound } from "../domain/errors.js";
import type { SubscriptionInput, SubscriptionUpdate } from "../domain/schemas.js";
import type { MessageAuthor, Subscription, SubscriptionStatus, SubscriptionView, ToolProviderConfig } from "../domain/types.js";
import type { Clock, IdGenerator, Logger, Stores } from "../ports/index.js";
import { KeyedLock } from "../util/keyed-lock.js";
import { isExposed, type ToolService } from "./tool-service.js";

/** 1 つの購読で Bot が動くのは、1 時間にこの回数まで */
export const MAX_EVENTS_PER_HOUR = 20;
const HOUR_MS = 3600_000;
const MIN_RETRY_MS = 1_000;
const MAX_RETRY_MS = 5 * 60_000;
/** これより長くつながっていたら、次は最初の間隔からやり直す */
const STABLE_MS = 60_000;
/** 一覧の変更の知らせで取り直すのは、1 つの提供元で 1 分に 1 回まで */
const REFRESH_EVERY_MS = 60_000;
const MAX_PER_BOT = 20;

export type EventAuthor = Extract<MessageAuthor, { type: "event" }>;

export interface SubscriptionServiceDeps {
  stores: Stores;
  tools: ToolService;
  /** Bot の受信箱に入れる。待っているものにまとめたら false */
  deliver(agentId: string, author: EventAuthor, uri: string): Promise<boolean>;
  ids: IdGenerator;
  clock: Clock;
  logger: Logger;
}

interface Watch {
  key: string;
  ac: AbortController;
  status: SubscriptionStatus;
}
interface Quota {
  from: number;
  used: number;
  /** 上限を超えた分。次の枠で届ける */
  late?: { uris: Set<string>; timer: ReturnType<typeof setTimeout> };
}

export class SubscriptionService {
  /** 提供元ごとに 1 本 */
  private readonly watches = new Map<string, Watch>();
  private readonly quotas = new Map<string, Quota>();
  private readonly refreshes = new Map<string, { at: number; timer?: ReturnType<typeof setTimeout> }>();
  private readonly lock = new KeyedLock();
  private stopped = true;

  constructor(private readonly d: SubscriptionServiceDeps) {}

  /** 起動時に、受信箱の再開の後で呼ぶ */
  async start(): Promise<void> {
    this.stopped = false;
    for (const p of await this.d.stores.toolProviders.list()) await this.providerChanged(p.id);
  }

  /** 道具を閉じる前に呼ぶ */
  stop(): void {
    this.stopped = true;
    for (const id of [...this.watches.keys()]) this.unwatch(id);
    for (const id of [...this.quotas.keys()]) this.forget(id);
    for (const r of this.refreshes.values()) clearTimeout(r.timer);
  }

  // ── 登録 ───────────────────────────────────────────────

  async list(agentId: string): Promise<SubscriptionView[]> {
    const own = (await this.d.stores.subscriptions.list()).filter((s) => s.agentId === agentId);
    return Promise.all(own.sort((a, b) => `${a.createdAt}${a.id}`.localeCompare(`${b.createdAt}${b.id}`)).map((s) => this.view(s)));
  }

  async create(agentId: string, input: SubscriptionInput): Promise<SubscriptionView> {
    return this.lock.run("edit", async () => {
      if ((await this.list(agentId)).length >= MAX_PER_BOT) throw invalid(`購読は、1 つの Bot に ${MAX_PER_BOT} 個までです`);
      const s: Subscription = { id: this.d.ids.next("sub"), agentId, ...input, enabled: input.enabled ?? true, createdAt: this.d.clock.now().toISOString() };
      const problem = await this.problem(s);
      if (problem) throw invalid(problem);
      await this.d.stores.subscriptions.upsert(s);
      await this.providerChanged(s.providerId);
      return this.view(s);
    });
  }

  async update(agentId: string, id: string, patch: SubscriptionUpdate): Promise<SubscriptionView> {
    return this.lock.run("edit", async () => {
      const next: Subscription = { ...(await this.load(agentId, id)), ...patch };
      await this.d.stores.subscriptions.upsert(next);
      if (!next.enabled) this.forget(id);
      await this.providerChanged(next.providerId);
      return this.view(next);
    });
  }

  async delete(agentId: string, id: string): Promise<void> {
    await this.lock.run("edit", async () => {
      const s = await this.load(agentId, id);
      await this.d.stores.subscriptions.delete(id);
      this.forget(id);
      await this.providerChanged(s.providerId);
    });
  }

  private async load(agentId: string, id: string): Promise<Subscription> {
    const s = await this.d.stores.subscriptions.get(id);
    if (!s || s.agentId !== agentId) throw notFound("subscription", id);
    return s;
  }

  private async view(s: Subscription): Promise<SubscriptionView> {
    if (!s.enabled) return s;
    const problem = await this.problem(s);
    const status = problem ? { state: "off" as const, error: problem } : this.watches.get(s.providerId)?.status;
    return { ...s, ...(status ? { status } : {}) };
  }

  /** 見張れない理由。なければ undefined */
  private async problem(s: Subscription): Promise<string | undefined> {
    const [p, a] = await Promise.all([this.d.stores.toolProviders.get(s.providerId), this.d.stores.agents.get(s.agentId)]);
    const tool = p && this.d.tools.watchTool(p.kind);
    if (!p || !tool) return "この道具では、変更を見張れません";
    if (!p.enabled) return `「${p.name}」は無効になっています`;
    if (a?.kind !== "bot" || !isExposed(p, tool) || !a.tools.find((b) => b.providerId === p.id)?.include.includes(tool)) return `この Bot に、「${p.name}」のリソースの読み取りを選んでください`;
    return undefined;
  }

  // ── 見張り ─────────────────────────────────────────────

  /** 提供元の設定を変えた・消した後に呼ぶ */
  async providerChanged(id: string): Promise<void> {
    await this.lock.run(`watch:${id}`, async () => {
      const p = await this.d.stores.toolProviders.get(id);
      const subs = (await this.d.stores.subscriptions.list()).filter((s) => s.providerId === id);
      if (!p) {
        for (const s of subs) {
          await this.d.stores.subscriptions.delete(s.id);
          this.forget(s.id);
        }
        clearTimeout(this.refreshes.get(id)?.timer);
        this.refreshes.delete(id);
      }
      const uris = new Set<string>();
      for (const s of p ? subs : []) if (s.enabled && !(await this.problem(s))) uris.add(s.uri);
      if (!p || !uris.size || this.stopped) return this.unwatch(id);
      const key = JSON.stringify([p.config, [...uris].sort()]);
      const cur = this.watches.get(id);
      // ログインし直したときは、待たずにつなぎ直す
      if (cur?.key === key && cur.status.state === "watching") return;
      this.unwatch(id);
      const w: Watch = { key, ac: new AbortController(), status: { state: "connecting", at: this.now(), ...(cur?.status.lostAt ? { lostAt: cur.status.lostAt } : {}) } };
      this.watches.set(id, w);
      void this.run(id, [...uris].sort(), w).catch((e) => this.d.logger.error("watch failed", { providerId: id, error: String(e) }));
    });
  }

  /** Bot を保存した・消した後に呼ぶ */
  async agentChanged(agentId: string): Promise<void> {
    const subs = (await this.d.stores.subscriptions.list()).filter((s) => s.agentId === agentId);
    if (!(await this.d.stores.agents.get(agentId))) {
      for (const s of subs) {
        await this.d.stores.subscriptions.delete(s.id);
        this.forget(s.id);
      }
    }
    for (const id of new Set(subs.map((s) => s.providerId))) await this.providerChanged(id);
  }

  private unwatch(id: string): void {
    this.watches.get(id)?.ac.abort();
    this.watches.delete(id);
  }

  /** 切れたら、間隔を空けてつなぎ直す */
  private async run(id: string, uris: string[], w: Watch): Promise<void> {
    const { signal } = w.ac;
    let wait = MIN_RETRY_MS;
    while (!signal.aborted) {
      let since: number | undefined;
      let error: string | undefined;
      try {
        await this.d.tools.watch(id, uris, {
          ready: () => {
            since = Date.now();
            w.status = { state: "watching", at: this.now(), ...(w.status.lostAt ? { lostAt: w.status.lostAt } : {}) };
          },
          updated: (uri) => void this.updated(id, uri).catch((e) => this.d.logger.error("event not delivered", { providerId: id, error: String(e) })),
        }, signal);
      } catch (e) {
        error = (e as Error)?.message || String(e);
      }
      if (signal.aborted) return;
      if (since !== undefined && Date.now() - since >= STABLE_MS) wait = MIN_RETRY_MS;
      const lostAt = since !== undefined ? this.now() : w.status.lostAt;
      w.status = { state: "connecting", at: this.now(), ...(error ? { error } : {}), ...(lostAt ? { lostAt } : {}) };
      await sleep(wait, signal);
      wait = Math.min(wait * 2, MAX_RETRY_MS);
    }
  }

  // ── 届いたもの ─────────────────────────────────────────

  private async updated(providerId: string, uri: string): Promise<void> {
    const subs = (await this.d.stores.subscriptions.list()).filter((s) => s.providerId === providerId && s.enabled && covers(s.uri, uri));
    for (const s of subs) await this.deliver(s.id, uri);
  }

  private deliver(id: string, uri: string): Promise<void> {
    return this.lock.run(`sub:${id}`, async () => {
      const s = await this.d.stores.subscriptions.get(id);
      const p = s && (await this.d.stores.toolProviders.get(s.providerId));
      if (!s?.enabled || !p || this.stopped || (await this.problem(s))) return;
      const now = Date.now();
      let q = this.quotas.get(id);
      if (!q || now - q.from >= HOUR_MS) {
        clearTimeout(q?.late?.timer);
        this.quotas.set(id, (q = { from: now, used: 0 }));
      }
      if (q.used >= MAX_EVENTS_PER_HOUR) {
        if (q.late) return void q.late.uris.add(uri);
        const uris = new Set([uri]);
        const timer = setTimeout(() => {
          this.quotas.delete(id);
          for (const u of uris) void this.deliver(id, u).catch((e) => this.d.logger.error("event not delivered", { id, error: String(e) }));
        }, q.from + HOUR_MS - now).unref();
        q.late = { uris, timer };
        return;
      }
      if (await this.d.deliver(s.agentId, { type: "event", providerId: p.id, name: p.name, subscriptionId: id, instruction: s.instruction }, uri)) q.used++;
    });
  }

  private forget(id: string): void {
    clearTimeout(this.quotas.get(id)?.late?.timer);
    this.quotas.delete(id);
  }

  /** 道具の一覧が変わったと知らされた。続けて届いてもまとめる */
  toolsChanged(providerId: string): void {
    if (this.stopped) return;
    const r = this.refreshes.get(providerId) ?? { at: -Infinity };
    this.refreshes.set(providerId, r);
    r.timer ??= setTimeout(() => {
      r.timer = undefined;
      r.at = Date.now();
      this.d.tools.refresh(providerId, { auto: true }).catch((e) => this.d.logger.warn("tool refresh failed", { providerId, error: String(e) }));
    }, Math.max(0, r.at + REFRESH_EVERY_MS - Date.now())).unref();
  }

  private now(): string {
    return this.d.clock.now().toISOString();
  }
}

/** 同じものか、その下にあるもの。サーバーが決めた文字列をそのまま Bot に渡すので、形も確かめる */
function covers(watched: string, uri: string): boolean {
  if (uri === watched) return true;
  return uri.length <= 1_000 && /^[\x21-\x7e]+$/.test(uri) && uri.startsWith(watched.endsWith("/") ? watched : `${watched}/`);
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    timer.unref();
    signal.addEventListener("abort", done);
  });
}

/** 受信箱に入れる文章。uri は後から足せるよう、最後に並べる */
export const eventText = (instruction: string, uri: string) =>
  `見張っているリソースが変わりました。中身は、リソースを読む道具で確かめてください。\n\nユーザーが前もって書いた指示：\n${instruction}\n\n変わったリソース：\n- ${uri}`;
