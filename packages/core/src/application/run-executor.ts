import { invalid, notFound } from "../domain/errors.js";
import { relayedFromUser } from "../domain/outsider.js";
import { addUsage, emptyUsage, type AgentProfile, type ChatMessage, type MessageAuthor, type ModelOverride, type RunEvent, type Session, type UserInput, type VoiceGuideKind } from "../domain/types.js";
import type { AgentEngine, Clock, IdGenerator, Logger, ResolvedAgentSpec, RunHandle, Stores, ToolResultMeta, TurnRecall } from "../ports/index.js";
import { visibleHistory } from "./context-window.js";
import { attachmentIds, defaultTimezone, forModel, MESSAGE_FORMAT_GUIDE, renderMessage, voiceGuideText } from "./message-format.js";
import type { RunChannel, RunRegistry } from "./run-registry.js";
import { beforeSilence, isSilentReply, maybeSilent } from "./silence.js";
import type { AgentSpecBuilder, SpecExtras } from "./spec-builder.js";

export interface RunExecutorDeps {
  stores: Stores;
  engine: AgentEngine;
  specBuilder: AgentSpecBuilder;
  runs: RunRegistry;
  ids: IdGenerator;
  clock: Clock;
  logger: Logger;
  /** 長期記憶。ユーザーの発言に過去の記録を添える */
  recall?: TurnRecall;
  /** 通話中の発言に添える音声通話の決まりの種類。通話の開始時に決まったものを返す。省略時は basic */
  voiceGuideKind?: () => VoiceGuideKind;
}

/** 記録を探すのを待つ上限。超えたら添えずに始める（返信を待たせない） */
const RECALL_WAIT_MS = 1_000;

export interface StartedRun {
  runId: string;
  sessionId: string;
  channel: RunChannel;
  /** 実行が終わるまで待つ */
  done: Promise<{ messages: ChatMessage[]; events: RunEvent[] }>;
}

/** まったく同じツール呼び出しが、この回数失敗したら止める */
const MAX_SAME_FAILURES = 3;
/** 自動判定の拒否が、続けてか合計でこの回数になったら止める。少しずつ変えて試し続けるのを防ぐ */
const MAX_AUTO_DENIALS = { inRow: 3, total: 20 };

/** ツールの呼び出しを繰り返して終わらない実行を見つける。止めるべきなら理由を返す */
function loopGuard(maxTurns: number | undefined): (e: RunEvent) => string | undefined {
  const calls = new Map<string, string>();
  const failures = new Map<string, number>();
  let turns = 0;
  let inRow = 0;
  let denied = 0;
  return (e) => {
    if (e.type === "tool.started") calls.set(e.callId, JSON.stringify([e.name, e.args]));
    if (e.type === "tool.completed" && e.approval?.status === "auto-approved") inRow = 0;
    if (e.type === "tool.completed" && e.approval?.status === "auto-denied") {
      denied++;
      if (++inRow >= MAX_AUTO_DENIALS.inRow || denied >= MAX_AUTO_DENIALS.total) return `自動判定で ${inRow >= MAX_AUTO_DENIALS.inRow ? `続けて ${inRow}` : `合計 ${denied}`} 回拒否されたため、実行を止めました`;
    }
    if (e.type === "tool.completed" && e.isError && e.approval?.status !== "questioned") {
      const key = calls.get(e.callId) ?? e.callId;
      const n = (failures.get(key) ?? 0) + 1;
      failures.set(key, n);
      if (n >= MAX_SAME_FAILURES) return `同じツール呼び出しが ${n} 回失敗したため、実行を止めました`;
    }
    if (e.type === "message.completed" && e.message.role === "assistant" && maxTurns && ++turns >= maxTurns && e.message.meta.stopReason === "toolUse") {
      return `応答が ${maxTurns} 回に達したため、実行を止めました`;
    }
    return undefined;
  };
}

/** 道具の結果に、全文の ID と承認の印を付ける。モデルに渡す native には入れない */
function withResultMeta<E extends { type: string }>(e: E | RunEvent, meta: ReadonlyMap<string, ToolResultMeta>): E | RunEvent {
  const ev = e as RunEvent;
  if (ev.type === "tool.completed") {
    const { approval, asked } = meta.get(ev.callId) ?? {};
    return approval || asked ? { ...ev, ...(approval ? { approval } : {}), ...(asked ? { asked } : {}) } : ev;
  }
  if (ev.type !== "message.completed" || ev.message.role !== "tool") return e;
  const parts = ev.message.parts.map((p) => (p.type === "toolResult" ? { ...p, ...shown(meta.get(p.callId)) } : p));
  return { ...ev, message: { ...ev.message, parts } };
}

/** カードは、結果ではなく呼び出した応答に付ける */
function shown({ card: _, ...rest }: ToolResultMeta = {}): Omit<ToolResultMeta, "card"> {
  return rest;
}

/** モデルに渡す直前の状態 */
export interface PreparedRun {
  session: Session;
  spec: ResolvedAgentSpec;
  /** 切り詰めた後の会話（保存されたままの形） */
  history: ChatMessage[];
  timezone: string;
  /** 最後の通話開始より後で、history にもう添えてある音声通話の決まり */
  voiceGuides: VoiceGuideKind[];
}

export interface RunStartRequest {
  session: Session;
  agent: AgentProfile;
  input: UserInput;
  author?: MessageAuthor;
  /** 届いた日時。省略時は今 */
  receivedAt?: string;
  extras?: () => Promise<SpecExtras>;
  override?: ModelOverride;
  fallbackMissingOverrideModel?: boolean;
  /** 会話が長すぎるとき、モデルに渡す前に縮める。run の後に組み立て直す */
  fit?: {
    needed(p: PreparedRun, inputText: string): boolean;
    run(signal: AbortSignal, prepare: () => Promise<PreparedRun>): Promise<void>;
  };
  /** 会話がコンテキストに入らなくなりそうなときだけ、古い部分を要約に置き換える（チャットだけ。chat-compaction.ts） */
  compact?: boolean;
  /** 永続コンテキストを変えず、この 1 回の実行に渡す履歴だけを切り出す */
  sliceHistory?(p: PreparedRun, inputText: string): ChatMessage[];
  /** 本人以外が発端の実行。履歴に添えてある過去の記録を見せない */
  fromOutsider?: boolean;
  /** 連鎖のはじめの相手（Bot Chat）。本人が始めたやりとりで、ほかの Bot から頼まれたものかを見分ける */
  origin?: MessageAuthor;
  /** 音声通話モードでの発言か */
  voice?: boolean;
  /** 黙って終える合図（silence.ts）を受け付けるか。応答のたびに確かめる */
  maySilence?(): boolean;
  /** 道具が、呼び出した応答にカードを添えたとき。なければカードは付けない */
  onCard?(message: ChatMessage): Promise<void>;
  /** steer した入力が会話に入ったとき。戻り値を履歴に保存する */
  onInputConsumed?(inputId: string): Promise<{ input: UserInput; receivedAt: string; voice?: boolean } | undefined>;
}

/**
 * 1 回の実行を開始し、結果を保存する。チャットと Bot Chat の共通部分。
 * 実行は呼び出し元（HTTP 接続）から独立して最後まで走る。
 */
export class RunExecutor {
  constructor(private readonly d: RunExecutorDeps) {}

  /** excludeRunId の実行が保存したメッセージは含めない */
  async prepare(req: Pick<RunStartRequest, "agent" | "extras" | "override" | "fallbackMissingOverrideModel"> & { sessionId: string }, excludeRunId?: string): Promise<PreparedRun> {
    const { stores, specBuilder } = this.d;
    const session = await stores.sessions.get(req.sessionId);
    if (!session) throw notFound("session", req.sessionId);
    const extras = await req.extras?.();
    const spec = await specBuilder.resolve(req.agent, session.id, {
      ...extras,
      override: req.override ?? extras?.override,
      fallbackMissingOverrideModel: req.fallbackMissingOverrideModel ?? extras?.fallbackMissingOverrideModel,
      prompt: [MESSAGE_FORMAT_GUIDE, extras?.prompt].filter(Boolean).join("\n\n"),
    });
    const all = await stores.messages.listBySession(session.id);
    const history = visibleHistory(excludeRunId ? all.filter((m) => m.meta.runId !== excludeRunId) : all, session.context);
    return { session, spec, history, timezone: await this.timezone(), voiceGuides: guidesInCall(all, history) };
  }

  /**
   * 送られた画像を、道具から参照できるように保存して ID を付ける。この会話ですでに保存したものはそのまま。
   * 保存できなくても、画像は ID なしで送る
   */
  async keepImages(sessionId: string, input: UserInput): Promise<UserInput> {
    if (!input.images?.length) return input;
    const { stores, ids, clock, logger } = this.d;
    const images = [];
    for (const { id: old, mimeType, data } of input.images) {
      try {
        if (old && (await stores.toolFiles.get(old))?.sessionId === sessionId) {
          images.push({ id: old, mimeType, data });
          continue;
        }
        const id = ids.next("file");
        await stores.toolFiles.save({ id, sessionId, name: id, mimeType, data: Buffer.from(data, "base64"), createdAt: clock.now().toISOString() });
        images.push({ id, mimeType, data });
      } catch (e) {
        logger.warn("sent image not saved", { sessionId, error: String(e) });
        images.push({ mimeType, data });
      }
    }
    return { ...input, images };
  }

  /** 実行中の会話に追加する。できなければ false。画像は keepImages を通しておく（後で保存する発言と同じ文字列にするため） */
  async steer(sessionId: string, inputId: string, input: UserInput, receivedAt: string, voice?: boolean): Promise<boolean> {
    const text = renderMessage({ text: input.text, receivedAt, ...(voice ? { voice: true } : {}), attachments: attachmentIds(input.images) }, await this.timezone());
    return this.d.runs.steer(sessionId, inputId, { ...input, text });
  }

  private async timezone(): Promise<string> {
    return (await this.d.stores.settings.get()).timezone ?? defaultTimezone();
  }

  async start(req: RunStartRequest): Promise<StartedRun> {
    const { stores, runs, ids, logger } = this.d;
    const { session, agent } = req;
    let { input } = req;
    const sessionId = session.id;
    const runId = ids.next("run");
    const channel = runs.acquire(sessionId, agent.id, runId); // 実行中なら busy を投げる

    try {
      const [prepared, recall] = await Promise.all([this.prepare({ ...req, sessionId }), this.recallFor(req)]);
      if (input.images?.length && !prepared.spec.model.input.includes("image")) {
        throw invalid(`モデル '${prepared.spec.model.name ?? prepared.spec.model.modelId}' は画像入力に対応していません`);
      }
      input = await this.keepImages(sessionId, input);
      // 音声通話の決まりは、通話の最初の発言にだけ添える（切り詰めで見えなくなっていたら添え直す）
      const guideKind = req.voice ? (this.d.voiceGuideKind?.() ?? "basic") : undefined;
      const voiceGuide = guideKind && !prepared.voiceGuides.includes(guideKind) ? guideKind : undefined;
      const userMessage = { ...this.userMessage(sessionId, runId, input, req.author, req.receivedAt, req.voice, voiceGuide), ...(recall ? { recall } : {}) };
      await stores.messages.append([userMessage]);
      await stores.sessions.patch(sessionId, {
        ...(session.kind === "chat" && !session.title ? { title: input.text.slice(0, 40) } : {}),
        updatedAt: userMessage.createdAt,
      });

      channel.publish({ type: "run.started", runId, sessionId, userMessage });

      const done = this.pump(channel, prepared, userMessage, req).finally(() => runs.release(sessionId, runId));
      done.catch((e) => logger.error("run pump failed", { runId, error: String(e) }));
      return { runId, sessionId, channel, done };
    } catch (e) {
      // 開始前に失敗したら排他を解除
      channel.publish({ type: "run.failed", runId, error: (e as Error).message });
      runs.release(sessionId, runId);
      throw e;
    }
  }

  /** 入力中の下書きで、送信より前に過去の記録を探しておく。結果は待たない */
  draft(agentId: string, sessionId: string, text: string): void {
    if (text.trim()) this.d.recall?.draft({ agentId, sessionId, text });
  }

  /** ユーザー本人の発言と、本人に頼まれたほかの Bot からの依頼にだけ添える。Bot の返信や知らせ・外部チャットからのものには添えない */
  private async recallFor(req: RunStartRequest): Promise<string | undefined> {
    const { recall, logger } = this.d;
    if (!recall || !req.input.text.trim()) return undefined;
    if (req.author && req.author.type !== "user" && !relayedFromUser(req.author, req.origin)) return undefined;
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        recall.recall({ agentId: req.agent.id, sessionId: req.session.id, text: req.input.text, signal: ac.signal }),
        new Promise<undefined>((r) => {
          timer = setTimeout(() => {
            ac.abort();
            r(undefined);
          }, RECALL_WAIT_MS);
        }),
      ]);
    } catch (e) {
      logger.warn("recall failed", { error: String(e) });
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  private userMessage(sessionId: string, runId: string, input: UserInput, author?: MessageAuthor, receivedAt?: string, voice?: boolean, voiceGuide?: VoiceGuideKind): ChatMessage {
    const now = this.d.clock.now().toISOString();
    return {
      id: this.d.ids.next("msg"),
      sessionId,
      role: "user",
      ...(author ? { author } : {}),
      parts: [{ type: "text", text: input.text }, ...(input.images ?? []).map((i) => ({ type: "image" as const, ...i }))],
      meta: { runId, ...(voice ? { voice: true } : {}), ...(voiceGuide ? { voiceGuide } : {}) },
      createdAt: now,
      receivedAt: receivedAt ?? now,
    };
  }

  /** エンジンを動かす。縮めている間に中断されたら undefined */
  private async launch(runId: string, prepared: PreparedRun, userMessage: ChatMessage, req: RunStartRequest): Promise<{ handle: RunHandle; spec: ResolvedAgentSpec } | undefined> {
    const { runs, engine } = this.d;
    const sessionId = prepared.session.id;
    let p = prepared;
    const voiceGuide = userMessage.meta.voiceGuide;
    const inputForFit = [voiceGuide && voiceGuideText(voiceGuide), userMessage.recall, req.input.text].filter(Boolean).join("\n");
    if (req.fit?.needed(p, inputForFit)) {
      const ac = new AbortController();
      runs.attach(runId, { abort: () => ac.abort() });
      const again = () => this.prepare({ ...req, sessionId }, runId);
      await req.fit.run(ac.signal, again);
      if (!ac.signal.aborted) p = await again();
      if (ac.signal.aborted) return undefined;
    }
    const history = req.sliceHistory ? req.sliceHistory(p, inputForFit) : p.history;
    const text = renderMessage({ text: req.input.text, author: req.author, receivedAt: userMessage.receivedAt!, ...(userMessage.recall ? { recall: userMessage.recall } : {}), ...(req.voice ? { voice: true } : {}), ...(voiceGuide ? { voiceGuide } : {}), attachments: attachmentIds(userMessage.parts.filter((x) => x.type === "image")) }, p.timezone);
    const context = p.session.context;
    const compaction = req.compact
      ? { window: p.spec.model.contextWindow, since: context?.summary !== undefined ? Date.parse(context.trimmedAt) || 0 : 0, inputMessageId: userMessage.id }
      : undefined;
    const handle = engine.start({
      runId,
      sessionId,
      spec: p.spec,
      history: history.map((m) => forModel(m, p.timezone, !req.fromOutsider)),
      input: { ...req.input, text },
      ...(compaction ? { compaction } : {}),
    });
    runs.attach(runId, handle, p.spec.provider.id);
    return { handle, spec: p.spec };
  }

  private async pump(channel: RunChannel, prepared: PreparedRun, userMessage: ChatMessage, req: RunStartRequest) {
    const { stores, clock, logger } = this.d;
    const runId = channel.runId;
    const sessionId = channel.sessionId;
    const saved: ChatMessage[] = [];
    const events: RunEvent[] = [];
    let usage = emptyUsage();
    /** 合図かもしれないので、まだ画面に流していない書きかけ。undefined なら、そのまま流す */
    let held: string | undefined;
    const emit = (e: RunEvent) => {
      events.push(e);
      channel.publish(e);
    };
    try {
      const launched = await this.launch(runId, prepared, userMessage, req);
      if (!launched) {
        emit({ type: "run.failed", runId, error: "aborted", aborted: true });
        return { messages: saved, events };
      }
      const { handle, spec } = launched;
      const guard = loopGuard(spec.maxTurns);
      let stopped: string | undefined;
      for await (const raw of handle.events) {
        const e = withResultMeta(raw, spec.resultMeta);
        if (e.type === "input.consumed") {
          this.d.runs.inputConsumed(runId, e.inputId);
          const consumed = await req.onInputConsumed?.(e.inputId);
          if (!consumed) continue;
          const message = this.userMessage(sessionId, runId, consumed.input, { type: "user" }, consumed.receivedAt, consumed.voice);
          await stores.messages.append([message]);
          emit({ type: "message.injected", runId, inboxId: e.inputId, message });
          continue;
        }
        if (e.type === "message.started") held = req.maySilence?.() ? "" : undefined;
        if (e.type === "text.delta" && held !== undefined) {
          held += e.delta;
          if (maybeSilent(held)) continue;
          emit({ ...e, delta: held });
          held = undefined;
          continue;
        }
        if (e.type === "message.completed") {
          const checked = req.maySilence?.() ? markSilence(e.message) : e.message;
          const message = req.voice && checked.role === "assistant" && !checked.meta.voice ? { ...checked, meta: { ...checked.meta, voice: true } } : checked;
          await stores.messages.append([message]);
          saved.push(message);
          if (message.meta.usage) usage = addUsage(usage, message.meta.usage);
          emit(message === e.message ? e : { ...e, message });
          for (const p of message.role === "tool" && req.onCard ? message.parts : []) {
            const card = p.type === "toolResult" ? spec.resultMeta.get(p.callId)?.card : undefined;
            const i = card && p.type === "toolResult" ? saved.findLastIndex((m) => m.parts.some((x) => x.type === "toolCall" && x.callId === p.callId)) : -1;
            if (!card || i < 0) continue;
            const asked = (saved[i] = { ...saved[i]!, meta: { ...saved[i]!.meta, card } });
            await stores.messages.append([asked]); // 同じ ID なら、元の位置のまま置き換わる
            await req.onCard!(asked);
            emit({ type: "message.updated", runId, message: asked });
          }
          if (!stopped && (stopped = guard(e))) {
            logger.warn("run stopped", { runId, reason: stopped });
            handle.abort();
          }
          continue;
        }
        if (e.type === "context.compacted" && req.compact && e.startMessageId && e.summary !== undefined) {
          await stores.sessions.patch(sessionId, { context: { startMessageId: e.startMessageId, trimmedAt: clock.now().toISOString(), summary: e.summary } });
        }
        emit(e);
        if (!stopped && (stopped = guard(e))) {
          logger.warn("run stopped", { runId, reason: stopped });
          handle.abort();
        }
      }
      const result = await handle.done;
      // イベントで届かなかったメッセージがあれば保存（エンジン実装の保険）
      const missing = result.messages
        .filter((m) => !saved.some((s) => s.id === m.id))
        .map((m) => (req.voice && m.role === "assistant" && !m.meta.voice ? { ...m, meta: { ...m.meta, voice: true } } : m));
      if (missing.length) {
        await stores.messages.append(missing);
        saved.push(...missing);
      }
      emit(
        stopped
          ? { type: "run.failed", runId, error: stopped }
          : result.error || result.aborted
          ? { type: "run.failed", runId, error: result.error ?? "aborted", aborted: result.aborted }
          : { type: "run.completed", runId, usage: result.usage ?? usage },
      );
    } catch (e) {
      logger.error("run failed", { runId, error: String(e) });
      emit({ type: "run.failed", runId, error: (e as Error).message });
    }
    await stores.sessions.patch(sessionId, { updatedAt: clock.now().toISOString() });
    return { messages: saved, events };
  }
}

/** 黙って終える合図のある応答に印を付ける。文もあれば、合図だけを消して残す。道具を呼んでいる途中や、失敗した応答は変えない */
function markSilence(m: ChatMessage): ChatMessage {
  if (m.role !== "assistant" || m.meta.error || m.parts.some((p) => p.type === "toolCall")) return m;
  const text = m.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n");
  if (isSilentReply(text)) return { ...m, meta: { ...m.meta, silent: true } };
  const rest = beforeSilence(text);
  if (rest === undefined) return m;
  const first = m.parts.findIndex((p) => p.type === "text");
  return { ...m, parts: m.parts.flatMap((p, i): ChatMessage["parts"] => (p.type !== "text" ? [p] : i === first ? [{ ...p, text: rest }] : [])), meta: { ...m.meta, quiet: true } };
}

/** 最後の通話開始より後のメッセージのうち、モデルに見えている履歴に添えてある音声通話の決まり */
function guidesInCall(all: ChatMessage[], visible: ChatMessage[]): VoiceGuideKind[] {
  const ids = new Set(visible.map((m) => m.id));
  const out: VoiceGuideKind[] = [];
  for (let i = all.length - 1; i >= 0; i--) {
    const m = all[i]!;
    if (m.meta.call?.event === "started") break;
    if (m.meta.voiceGuide && ids.has(m.id)) out.push(m.meta.voiceGuide);
  }
  return out;
}
