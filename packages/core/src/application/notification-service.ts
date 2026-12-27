import { createHash } from "node:crypto";
import { invalid, notFound } from "../domain/errors.js";
import type { PushDevice, PushDeviceView, PushTarget, RunEvent, Session } from "../domain/types.js";
import type { Clock, Logger, PushMessage, PushResult, PushSender, Stores } from "../ports/index.js";
import type { EventHub } from "./event-hub.js";
import type { QuestionService } from "./question-service.js";

/** 見ている人に送らないよう、画面から「見た」と届くのを待つ */
const DELAY_MS = 5_000;
/** 「見た」は、通知の用意より先に届くことがある */
const SEEN_MS = 60_000;
const DAY_SECONDS = 24 * 60 * 60;
const MAX_BODY_CHARS = 150;
/** やり直すまでの時間。この数だけやり直す */
const RETRY_MS = [2_000, 10_000];
const MAX_RETRY_MS = 60_000;

export interface NotificationServiceDeps {
  stores: Pick<Stores, "agents" | "sessions" | "messages" | "approvals" | "pushDevices">;
  hub: EventHub;
  questions: Pick<QuestionService, "list">;
  senders: PushSender[] | (() => PushSender[]);
  clock: Clock;
  logger: Logger;
  delayMs?: number;
  retryMs?: number[];
}

/** 終わった実行。id は実行の ID（始められなかったときは受信箱の ID） */
export interface FinishedRun {
  id: string;
  sessionId: string;
  text?: string;
  error?: string;
}

/** 返信・失敗・承認待ち・質問を端末に知らせる。待っている間に止まった分は送らない */
export class NotificationService {
  private readonly seenIds = new Map<string, number>();
  private readonly timers = new Set<NodeJS.Timeout>();
  /** 待っている間に増えた分を 1 通にまとめる。キーは種類と会話 */
  private readonly waiting = new Map<string, string[]>();
  /** 始まったチャットの実行。始められなかったものは、送った画面にそのまま伝わる */
  private readonly started = new Set<string>();
  private readonly ac = new AbortController();

  constructor(private readonly d: NotificationServiceDeps) {}

  /** allowed は、登録した人が今もログインを許されているか */
  async start(allowed?: (email: string | undefined) => boolean): Promise<void> {
    const events = this.d.hub.subscribe(this.ac.signal);
    void (async () => {
      for await (const e of events) if ("sessionId" in e) this.onRunEvent(e.sessionId, e.event);
    })().catch((e) => this.d.logger.error("notifications stopped", { error: String(e) }));
    if (allowed) for (const dev of await this.d.stores.pushDevices.list()) if (!allowed(dev.email)) await this.d.stores.pushDevices.delete(dev.id);
  }

  stop(): void {
    this.ac.abort();
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }

  // ── 端末 ───────────────────────────────────────────────

  async info(): Promise<{ publicKey?: string; devices: PushDeviceView[]; kinds: string[] }> {
    const devices = (await this.d.stores.pushDevices.list()).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(view);
    const list = typeof this.d.senders === "function" ? this.d.senders() : this.d.senders;
    // 登録できる通知先の種類。アプリは "fcm" があるかで、通知を使えるかを決める
    const kinds = list.filter((s) => s.kind === "web" || s.parseTarget).map((s) => s.kind);
    return { publicKey: await this.sender("web")?.publicKey?.(), devices, kinds };
  }

  async register(target: PushTarget, label: string, email?: string): Promise<PushDeviceView> {
    let key: string;
    let resolved: PushTarget;
    if (target.kind === "web" && typeof target.endpoint === "string") {
      key = target.endpoint;
      resolved = target;
    } else {
      const s = this.sender(target.kind);
      if (!s) throw invalid(`'${target.kind}' の通知先には対応していません`);
      if (!s.parseTarget) throw invalid(`'${target.kind}' の端末登録はサポートされていません`);
      const parsed = s.parseTarget(target as Record<string, unknown>);
      key = `${target.kind}:${parsed.key}`;
      resolved = parsed.target;
    }
    const id = `psh_${createHash("sha256").update(key).digest("hex").slice(0, 24)}`;
    const prev = await this.d.stores.pushDevices.get(id);
    return view(await this.d.stores.pushDevices.upsert({ id, target: resolved, label, ...(email ? { email } : {}), createdAt: prev?.createdAt ?? this.now() }));
  }

  async unregister(id: string): Promise<void> {
    if (!(await this.d.stores.pushDevices.delete(id))) throw notFound("device", id);
  }

  async test(id: string): Promise<{ ok: boolean; error?: string }> {
    const dev = await this.d.stores.pushDevices.get(id);
    if (!dev) throw notFound("device", id);
    const r = await this.attempt(dev, { title: "karakuri", body: "通知は正しく届いています", path: "/", tag: "test", ttlSeconds: 60 });
    await this.record(dev, r);
    if (r.status === "ok") return { ok: true };
    return { ok: false, error: r.status === "gone" ? "登録が無効になっています。もう一度オンにしてください" : r.error };
  }

  // ── きっかけ ───────────────────────────────────────────

  /** 画面で見た実行・承認・質問 */
  seen(ids: string[]): void {
    const now = Date.now();
    for (const [id, at] of this.seenIds) if (now - at > SEEN_MS) this.seenIds.delete(id);
    for (const id of ids) this.seenIds.set(id, now);
  }

  /** 少し前に画面で見たか */
  wasSeen(id: string): boolean {
    const at = this.seenIds.get(id);
    return at !== undefined && Date.now() - at <= SEEN_MS;
  }

  /** Bot の実行が終わり、新着になった */
  finished(run: FinishedRun): void {
    this.later(() => this.reportRun(run));
  }

  private onRunEvent(sessionId: string, e: RunEvent): void {
    switch (e.type) {
      case "run.started":
        this.started.add(e.runId);
        break;
      case "run.completed":
      case "run.failed":
        if (!this.started.delete(e.runId) || (e.type === "run.failed" && e.aborted)) break;
        this.later(() => this.reportChatRun(sessionId, e.runId, e.type === "run.failed" ? e.error : undefined));
        break;
      case "approval.requested":
        this.wait("approval", sessionId, e.approval.id);
        break;
      case "question.asked":
        this.wait("question", sessionId, e.question.id);
        break;
    }
  }

  private wait(kind: "approval" | "question", sessionId: string, id: string): void {
    const key = `${kind}:${sessionId}`;
    const ids = this.waiting.get(key);
    if (ids) return void ids.push(id);
    this.waiting.set(key, [id]);
    this.later(async () => {
      const added = this.waiting.get(key) ?? [];
      this.waiting.delete(key);
      await (kind === "approval" ? this.reportApprovals(sessionId, added) : this.reportQuestions(sessionId, added));
    });
  }

  private later(fn: () => Promise<void>): void {
    if (this.ac.signal.aborted) return;
    const t = setTimeout(() => {
      this.timers.delete(t);
      fn().catch((e) => this.d.logger.warn("notification not sent", { error: String(e) }));
    }, this.d.delayMs ?? DELAY_MS);
    this.timers.add(t);
  }

  // ── 中身 ───────────────────────────────────────────────

  private async reportChatRun(sessionId: string, runId: string, error?: string): Promise<void> {
    // Bot の分は、新着にするかどうかを知っている BotService から届く
    if ((await this.d.stores.sessions.get(sessionId))?.kind !== "chat") return;
    const last = (await this.d.stores.messages.listBySession(sessionId)).filter((m) => m.role === "assistant" && m.meta.runId === runId).at(-1);
    await this.reportRun({ id: runId, sessionId, error, text: last?.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n") });
  }

  private async reportRun(run: FinishedRun): Promise<void> {
    if (this.seenIds.has(run.id)) return;
    const to = await this.place(run.sessionId);
    if (!to?.notify || (to.session.kind === "bot" && !to.session.lastRun)) return; // 待っている間にリセットされた
    const body = run.error ? excerpt(`失敗しました：${run.error}`) : excerpt(run.text ?? "") || "返信が届きました";
    await this.send({ title: to.title, body, path: to.path, tag: `reply:${run.sessionId}`, ttlSeconds: DAY_SECONDS });
  }

  /** Bot が止まったままになるので、通知がオフでも送る。引数は秘密の値を含みうるので載せない */
  private async reportApprovals(sessionId: string, added: string[]): Promise<void> {
    const open = (await this.d.stores.approvals.listPending()).filter((a) => a.sessionId === sessionId && !this.seenIds.has(a.id));
    const to = open.some((a) => added.includes(a.id)) ? await this.place(sessionId) : undefined;
    if (!to) return;
    const first = open[0]!;
    const body = open.length > 1 ? `${open.length} 件の承認を待っています` : first.source ? `${first.source.name} が承認を待っています：${first.tool}` : `承認を待っています：${first.tool}`;
    await this.send({ title: to.title, body, path: to.path, tag: `approval:${sessionId}`, ttlSeconds: this.until(open) });
  }

  private async reportQuestions(sessionId: string, added: string[]): Promise<void> {
    const open = this.d.questions.list().filter((q) => q.sessionId === sessionId && !this.seenIds.has(q.id));
    const to = open.some((q) => added.includes(q.id)) ? await this.place(sessionId) : undefined;
    if (!to?.notify) return;
    const body = open.length > 1 ? `${open.length} 件の質問が答えを待っています` : `「${open[0]!.from}」が答えを待っています`;
    await this.send({ title: to.title, body, path: to.path, tag: `question:${sessionId}`, ttlSeconds: this.until(open) });
  }

  private async place(sessionId: string): Promise<{ session: Session; title: string; path: string; notify: boolean } | undefined> {
    const session = await this.d.stores.sessions.get(sessionId);
    const agent = session && (await this.d.stores.agents.get(session.agentId));
    if (!session || !agent) return undefined;
    const bot = session.kind === "bot";
    return {
      session,
      title: bot ? agent.name : session.title || "チャット",
      path: bot ? `/b/${encodeURIComponent(agent.id)}` : `/c/${encodeURIComponent(session.id)}`,
      notify: agent.notify !== false,
    };
  }

  private until(xs: { expiresAt: string }[]): number {
    const last = Math.max(...xs.map((x) => Date.parse(x.expiresAt)));
    return Math.max(60, Math.floor((last - this.d.clock.now().getTime()) / 1000));
  }

  // ── 送信 ───────────────────────────────────────────────

  private async send(m: PushMessage): Promise<void> {
    await Promise.all((await this.d.stores.pushDevices.list()).map((dev) => this.deliver(dev, m).catch((e) => this.d.logger.warn("push failed", { device: dev.id, error: String(e) }))));
  }

  private async deliver(dev: PushDevice, m: PushMessage, tried = 0): Promise<void> {
    const r = await this.attempt(dev, m);
    const wait = (this.d.retryMs ?? RETRY_MS)[tried];
    if (r.status !== "retry" || wait === undefined) return this.record(dev, r);
    await new Promise<void>((resolve) => setTimeout(resolve, Math.min(r.afterMs ?? wait, MAX_RETRY_MS)).unref());
    if (!this.ac.signal.aborted) await this.deliver(dev, m, tried + 1);
  }

  private async attempt(dev: PushDevice, m: PushMessage): Promise<PushResult> {
    const s = this.sender(dev.target.kind);
    if (!s) throw invalid(`'${dev.target.kind}' の端末には送れません`);
    return s.send(dev, m);
  }

  private async record(dev: PushDevice, r: PushResult): Promise<void> {
    const repo = this.d.stores.pushDevices;
    if (r.status === "gone") return void (await repo.delete(dev.id));
    const error = r.status === "ok" ? undefined : r.error;
    if (error) this.d.logger.warn("push failed", { device: dev.id, error });
    const cur = await repo.get(dev.id);
    if (!cur || (!error && !cur.lastError)) return; // 送っている間に消された端末を、戻さない
    const { lastError: _old, ...rest } = cur;
    await repo.upsert({ ...rest, ...(error ? { lastError: { at: this.now(), message: error } } : {}) });
  }

  private sender(kind: PushTarget["kind"]): PushSender | undefined {
    const list = typeof this.d.senders === "function" ? this.d.senders() : this.d.senders;
    return list.find((s) => s.kind === kind);
  }

  private now(): string {
    return this.d.clock.now().toISOString();
  }
}

const view = ({ target: _t, email: _e, ...rest }: PushDevice): PushDeviceView => rest;

/** Markdown の記号を外し、先頭だけにする */
export function excerpt(markdown: string, max = MAX_BODY_CHARS): string {
  const text = markdown
    .slice(0, max * 20)
    .replace(/^\s*(```|~~~).*$/gm, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(#{1,6}|>)\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "・")
    .replace(/\*\*|__|~~|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : text;
}
