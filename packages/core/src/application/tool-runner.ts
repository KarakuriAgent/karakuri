// すべての道具にかける共通の包み：承認と禁止・制限時間・中断・途中経過の間引き・長い結果の切り詰め
import type { ToolFileRef } from "../domain/types.js";
import type { AppViewRepo, Clock, IdGenerator, Logger, ToolContext, ToolFileRepo, ToolOutputRepo, ToolResult, ToolResultMeta, ToolSpec } from "../ports/index.js";
import { questionNote } from "../util/question-record.js";
import { stopwatch } from "../util/stopwatch.js";
import { sanitizeCard, sanitizeUiPage } from "../util/ui-parts.js";
import { estimateTokens, IMAGE_TOKENS } from "./context-window.js";
import type { Interact, Interaction } from "./interactions.js";
import type { GateCheck } from "./tool-gate.js";

export const DEFAULT_TOOL_TIMEOUT_MS = 120_000;
/** 1 件の上限 */
const MAX_RESULT_TOKENS = 8_000;
const RESULT_RATIO = 0.1;
/** 1 回の実行で読める合計の上限。会話の切り詰めは実行と実行の間にしか行われない */
const RUN_RATIO = 0.4;
/** 合計を使い切っていても、これだけは渡す */
const MIN_RESULT_TOKENS = 500;
const HEAD_RATIO = 0.7;
/** 省略の印の分 */
const MARKER_TOKENS = 100;
const MAX_SAVED_CHARS = 1_000_000;
const UPDATE_CHARS = 2_000;
const UPDATE_INTERVAL_MS = 1_000;
/** 道具が作るファイルの上限。1 回の呼び出しにつき */
const MAX_FILES = 4;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
/** 会話に残す、部品で描く結果の大きさ（JSON の文字数） */
const MAX_UI_CHARS = 200_000;

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/** 先頭の n 文字。サロゲートペアの途中では切らない */
const headChars = (s: string, n: number) => s.slice(0, n > 0 && n < s.length && isHigh(s.charCodeAt(n - 1)) ? n - 1 : n);
/** from 文字目から後ろ */
const tailFrom = (s: string, from: number) => s.slice(from > 0 && from < s.length && isLow(s.charCodeAt(from)) ? from + 1 : from);

/** 見積もりが maxTokens に収まるよう、前と後ろを残して間を省く。収まっていればそのまま返す */
export function truncateText(text: string, maxTokens: number, hint = "。続きが必要なら、範囲や条件を絞って呼び直してください"): string {
  if (estimateTokens(text) <= maxTokens) return text;
  const budget = Math.max(0, maxTokens - MARKER_TOKENS);
  const cost = (i: number) => (text.charCodeAt(i) < 128 ? 0.25 : 1);

  let end = 0;
  for (let used = 0; end < text.length && (used += cost(end)) <= budget * HEAD_RATIO; ) end++;
  let start = text.length;
  for (let used = 0; start > end && (used += cost(start - 1)) <= budget * (1 - HEAD_RATIO); ) start--;

  // 近くに行の境目があれば、そこで切る
  const lineEnd = text.lastIndexOf("\n", end - 1) + 1;
  if (lineEnd > end * 0.8) end = lineEnd;
  const lineStart = text.indexOf("\n", start) + 1;
  if (lineStart > 0 && lineStart - start < (text.length - start) * 0.2) start = lineStart;

  const head = headChars(text, end);
  const tail = tailFrom(text, start);
  const n = (v: number) => v.toLocaleString("en-US");
  return `${head}\n[… 省略：全 ${n(text.length)} 文字のうち ${n(head.length + tail.length)} 文字だけを表示${hint} …]\n${tail}`;
}

export interface ToolRunnerDeps {
  outputs: ToolOutputRepo;
  /** サーバーが用意した画面の置き場所。なければ出さない */
  apps?: { repo: AppViewRepo; agentId: string };
  /** 道具が作ったファイルの置き場所。なければ捨てる */
  files?: ToolFileRepo;
  ids: IdGenerator;
  clock: Clock;
  logger: Logger;
}

/** 1 回の実行につき 1 つ作る（読んだ量を数えるため） */
export class ToolRunner {
  private remaining: number;
  private readonly perResult: number;
  /** callId ごとの、結果に足す情報。callId は使い回されることがあり、新しい方で上書きする */
  readonly resultMeta = new Map<string, ToolResultMeta>();

  constructor(
    private readonly d: ToolRunnerDeps,
    window: number,
    private readonly gate?: GateCheck,
    private readonly interact?: Interact,
  ) {
    this.perResult = Math.min(MAX_RESULT_TOKENS, Math.floor(window * RESULT_RATIO));
    this.remaining = Math.floor(window * RUN_RATIO);
  }

  wrap(spec: ToolSpec): ToolSpec {
    return {
      ...spec,
      execute: async (raw, ctx) => {
        this.resultMeta.delete(ctx.callId);
        const talk = this.interact?.(spec, ctx);
        let result: ToolResult;
        try {
          // 判定したものと実行するものがずれないよう、複製した引数だけを使う
          const args = structuredClone(raw);
          const g = await this.gate?.(spec, args, ctx);
          if (g?.mark) this.resultMeta.set(ctx.callId, { approval: g.mark });
          // 承認を待つ時間は、制限時間に含めない
          result = g?.ok === false ? { content: [{ type: "text", text: g.text }], isError: true } : await runLimited(spec, args, { ...ctx, maxResultTokens: this.limitNow(), approvedByUser: g?.mark?.status === "approved", file: this.reader(ctx.sessionId) }, talk);
        } catch (e) {
          result = { content: [{ type: "text", text: (e as Error)?.message || String(e) }], isError: true };
        }
        const end = this.ask(result, ctx) || (!!result.endTurn && !result.isError);
        const r = this.noteAsked(await this.limit(await this.show(spec, this.parts(await this.keep(await this.label(result, ctx), ctx), ctx), ctx), ctx), ctx, talk);
        return end ? { ...r, endTurn: true } : r;
      },
    };
  }

  /** 途中でユーザーに聞いたことを、会話に残して Bot にも伝える。長い結果でも省かれないよう、切り詰めた後に足す */
  private noteAsked(r: ToolResult, ctx: ToolContext, talk?: Interaction): ToolResult {
    if (!talk?.asked.length) return r;
    const asked = structuredClone(talk.asked);
    const text = questionNote(asked);
    this.remaining -= estimateTokens(text);
    this.resultMeta.set(ctx.callId, { ...this.resultMeta.get(ctx.callId), asked });
    return { ...r, content: [...r.content, { type: "text", text }] };
  }

  /** 同じ会話のファイルだけを読ませる。ID を書き換えて、ほかの会話のものを読まれないように */
  private reader(sessionId: string): ToolContext["file"] {
    const repo = this.d.files;
    if (!repo) return undefined;
    return async (id) => {
      const f = await repo.get(id);
      return f && f.sessionId === sessionId ? f : undefined;
    };
  }

  /** 結果の画像を保存し、ほかの道具に渡せるように ID を伝える。長さの上限で省かれた画像も、ID で使える */
  private async label(r: ToolResult, ctx: ToolContext): Promise<ToolResult> {
    if (!this.d.files || r.isError) return r;
    const saved: string[] = [];
    for (const c of r.content) {
      if (c.type !== "image" || saved.length >= MAX_FILES) continue;
      try {
        const data = Buffer.from(c.data, "base64");
        if (data.byteLength > MAX_FILE_BYTES) continue;
        const id = this.d.ids.next("file");
        await this.d.files.save({ id, sessionId: ctx.sessionId, name: id, mimeType: c.mimeType, data, createdAt: this.d.clock.now().toISOString() });
        saved.push(id);
      } catch (e) {
        this.d.logger.warn("tool image not saved", { callId: ctx.callId, error: String(e) });
      }
    }
    return saved.length ? { ...r, content: [...r.content, { type: "text", text: `[画像の ID: ${saved.join("、")}]` }] } : r;
  }

  /** 作ったファイルを保存し、モデルには ID だけを伝える。残せなくても、結果は渡す */
  private async keep(r: ToolResult, ctx: ToolContext): Promise<ToolResult> {
    const { files, ...rest } = r;
    if (!files?.length) return rest;
    const refs: ToolFileRef[] = [];
    const notes: string[] = [];
    for (const [i, f] of files.entries()) {
      if (i >= MAX_FILES) {
        notes.push(`[ファイル ${files.length - MAX_FILES} 個は、多すぎるため捨てました]`);
        break;
      }
      if (f.data.byteLength > MAX_FILE_BYTES) {
        notes.push(`[${f.name} は大きすぎるため、保存していません]`);
        continue;
      }
      try {
        if (!this.d.files) throw new Error("no file store");
        const ref = { id: this.d.ids.next("file"), name: f.name, mimeType: f.mimeType };
        await this.d.files.save({ ...ref, sessionId: ctx.sessionId, data: f.data, createdAt: this.d.clock.now().toISOString() });
        refs.push(ref);
        notes.push(`[${f.name} をユーザーに見せました（ID: ${ref.id}）]`);
      } catch (e) {
        this.d.logger.warn("tool file not saved", { callId: ctx.callId, error: String(e) });
        notes.push(`[${f.name} は保存できませんでした]`);
      }
    }
    if (refs.length) this.resultMeta.set(ctx.callId, { ...this.resultMeta.get(ctx.callId), files: refs });
    return { ...rest, content: [...rest.content, { type: "text", text: notes.join("\n") }] };
  }

  /** 選んでもらう質問を、応答に添えるカードにする */
  private ask({ choices: c, isError }: ToolResult, ctx: ToolContext): boolean {
    if (!c || isError) return false;
    const card = sanitizeCard({ waiting: true, blocks: [{ type: "text", text: c.question }, { type: "choices", options: c.options }] });
    this.resultMeta.set(ctx.callId, { ...this.resultMeta.get(ctx.callId), card });
    return true;
  }

  /** 部品で描く結果をそろえて、結果の印に残す。大きすぎれば捨てる */
  private parts(r: ToolResult, ctx: ToolContext): ToolResult {
    const { ui, ...rest } = r;
    if (!ui || r.isError) return rest;
    try {
      const { toast: _t, refreshSeconds: _r, ...page } = sanitizeUiPage(ui);
      if (!page.blocks.length) return rest;
      if (JSON.stringify(page).length > MAX_UI_CHARS) throw new Error("too large");
      this.resultMeta.set(ctx.callId, { ...this.resultMeta.get(ctx.callId), ui: page });
      return { ...rest, content: [...rest.content, { type: "text", text: "[この結果は、画面の部品でもユーザーに見えています]" }] };
    } catch (e) {
      this.d.logger.warn("tool ui dropped", { callId: ctx.callId, error: String(e) });
      return rest;
    }
  }

  /** 画面を残し、出したことをモデルに伝える。残せなくても、結果は渡す */
  private async show(spec: ToolSpec, r: ToolResult, ctx: ToolContext): Promise<ToolResult> {
    const { app, ...rest } = r;
    const { apps } = this.d;
    if (!app || !apps || !spec.origin || r.isError) return rest;
    try {
      const id = this.d.ids.next("app");
      await apps.repo.save({ ...app, id, sessionId: ctx.sessionId, agentId: apps.agentId, providerId: spec.origin.providerId, createdAt: this.d.clock.now().toISOString() });
      this.resultMeta.set(ctx.callId, { ...this.resultMeta.get(ctx.callId), appId: id });
      return { ...rest, content: [...rest.content, { type: "text", text: "[この結果は、サーバーが用意した画面でも、ユーザーに見えています]" }] };
    } catch (e) {
      this.d.logger.warn("app view not saved", { callId: ctx.callId, error: String(e) });
      return rest;
    }
  }

  private limitNow(): number {
    return Math.max(MIN_RESULT_TOKENS, Math.min(this.perResult, this.remaining));
  }

  private async limit(r: ToolResult, ctx: ToolContext): Promise<ToolResult> {
    const limit = this.limitNow();
    const full = r.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("\n");
    const images = r.content.filter((c) => c.type === "image");
    const textTokens = estimateTokens(full);

    const room = limit - Math.min(textTokens, Math.floor(limit / 2));
    const kept = images.slice(0, Math.floor(room / IMAGE_TOKENS));
    const text = truncateText(full, limit - kept.length * IMAGE_TOKENS);
    const dropped = images.length - kept.length;
    const note = dropped ? [{ type: "text" as const, text: `[画像 ${dropped} 枚は、長さの上限を超えるため省略しました]` }] : [];
    this.remaining -= estimateTokens(text) + kept.length * IMAGE_TOKENS;

    if (text !== full) await this.save(full, ctx);
    // details は誰も読まないので、DB に残さない
    const content = text === full && !dropped ? r.content : [...(text ? [{ type: "text" as const, text }] : []), ...kept, ...note];
    return { content, ...(r.isError ? { isError: true } : {}) };
  }

  /** 画面で読むための全文。保存できなくても実行は続ける */
  private async save(full: string, ctx: ToolContext): Promise<void> {
    const text = full.length > MAX_SAVED_CHARS ? `${headChars(full, MAX_SAVED_CHARS)}\n[… 長すぎるため、ここから後ろは保存していません …]` : full;
    try {
      const id = this.d.ids.next("out");
      await this.d.outputs.save({ id, sessionId: ctx.sessionId, text, createdAt: this.d.clock.now().toISOString() });
      this.resultMeta.set(ctx.callId, { ...this.resultMeta.get(ctx.callId), fullOutputId: id });
    } catch (e) {
      this.d.logger.warn("tool output not saved", { callId: ctx.callId, error: String(e) });
    }
  }
}

/** 道具の実装が signal を無視しても、制限時間と中断で必ず戻る */
async function runLimited(spec: ToolSpec, args: unknown, ctx: ToolContext, interaction?: Interaction): Promise<ToolResult> {
  const ms = spec.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS;
  const ac = new AbortController();
  const over = new AbortController();
  const asking = AbortSignal.any([ac.signal, over.signal]);
  const updates = throttle(ctx.onUpdate);
  let onAbort: (() => void) | undefined;
  let expire = () => {};
  const clock = stopwatch(ms, () => expire());
  const paused = async <T>(fn: () => Promise<T>): Promise<T> => {
    clock.pause();
    try {
      return await fn();
    } finally {
      clock.resume();
    }
  };
  const ask: Partial<Pick<ToolContext, "ask" | "generate">> = interaction
    ? {
        ask: (q, s) => paused(() => interaction.ask(q, s ? AbortSignal.any([asking, s]) : asking)),
        generate: (r, s) => paused(() => interaction.generate(r, s ? AbortSignal.any([asking, s]) : asking)),
      }
    : {};
  try {
    return await Promise.race([
      new Promise<never>((_, reject) => {
        const stop = (message: string) => {
          reject(new Error(message));
          ac.abort();
        };
        onAbort = () => stop("中断しました");
        if (ctx.signal?.aborted) return onAbort();
        ctx.signal?.addEventListener("abort", onAbort, { once: true });
        expire = () => stop(`${Math.round(ms / 1000)} 秒以内に終わりませんでした。処理は続いている可能性があります`);
        clock.resume();
      }),
      // 中断済みなら始めない
      (async () => {
        ac.signal.throwIfAborted();
        return spec.execute(args, { ...ctx, ...ask, signal: ac.signal, onUpdate: updates.push });
      })(),
    ]);
  } finally {
    clock.close();
    over.abort(); // 戻った後に残った質問を取り消す
    if (onAbort) ctx.signal?.removeEventListener("abort", onAbort);
    updates.close();
  }
}

/** 末尾だけを、1 秒に 1 回まで流す（イベントは再接続用にすべて保持されるため） */
function throttle(emit: ToolContext["onUpdate"]) {
  let last = -Infinity;
  let pending: ToolResult | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  const flush = () => {
    timer = undefined;
    if (closed || !pending) return;
    const text = pending.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("\n");
    pending = undefined;
    last = Date.now();
    emit?.({ content: [{ type: "text", text: tailFrom(text, Math.max(0, text.length - UPDATE_CHARS)) }] });
  };
  return {
    push: (r: ToolResult) => {
      if (closed || !emit) return;
      pending = r;
      timer ??= setTimeout(flush, Math.max(0, last + UPDATE_INTERVAL_MS - Date.now()));
    },
    close: () => {
      closed = true;
      clearTimeout(timer);
    },
  };
}
