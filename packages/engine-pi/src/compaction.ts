// チャットの compact。モデルを呼ぶ直前（transformContext）に、入らなくなりそうなときだけ古い部分を要約に置き換える
import type { AgentMessage } from "@mariozechner/pi-agent-core";
import type { AssistantMessage, Context, Message, Tool, ToolResultMessage, UserMessage } from "@mariozechner/pi-ai";
import {
  COMPACTION_INSTRUCTION,
  compactionStart,
  conversationTokens,
  estimateTokens,
  IMAGE_TOKENS,
  needsCompaction,
  readSummary,
  summaryMessageText,
  SUMMARY_MAX_TOKENS,
  type CompactionBudget,
  type CompactionEntry,
  type RunCompaction,
} from "@karakuri/core";

const PRUNED_RESULT = "[会話が長くなったため、この結果は省きました]";
const PRUNED_IMAGE = "[会話が長くなったため、この画像は省きました]";
const INSTRUCTION_TOKENS = estimateTokens(COMPACTION_INSTRUCTION) + 40;

export interface CompactorOptions {
  compaction: RunCompaction;
  systemPrompt: string;
  tools: Tool[];
  /** 普段の応答の出力の上限 */
  maxOutput: number;
  /** 保存済みのメッセージなら、その ID */
  idOf(m: AgentMessage): string | undefined;
  /** 前に作った要約か（履歴の 1 件目に置かれたもの） */
  isSummary(m: AgentMessage): boolean;
  /** 普段の応答とまったく同じ設定で、モデルを 1 回呼ぶ（キャッシュを効かせるため） */
  call(context: Context, maxTokens: number, signal?: AbortSignal): Promise<AssistantMessage>;
  onCompacting(): void;
  onCompacted(r: { startMessageId?: string; summary?: string }): void;
  now?: () => number;
}

/** 1 回の実行ごとに作る。要約したら、それより後のモデル呼び出しでは同じ要約を使い続ける（先頭を変えないため） */
export class Compactor {
  private summary?: UserMessage;
  /** 要約の後に残した先頭 */
  private keepFrom?: AgentMessage;
  private since: number;
  /** 要約に失敗した。この実行では、古い結果を省くだけにする */
  private failed = false;
  private readonly budget: CompactionBudget;

  constructor(private readonly o: CompactorOptions) {
    this.since = o.compaction.since;
    this.budget = {
      window: o.compaction.window,
      fixed: estimateTokens(o.systemPrompt) + estimateTokens(JSON.stringify(o.tools.map((t) => [t.name, t.description, t.parameters]))),
      maxOutput: o.maxOutput,
    };
  }

  /** pi の transformContext。失敗しても投げない */
  async transform(messages: AgentMessage[], signal?: AbortSignal): Promise<AgentMessage[]> {
    try {
      const view = this.view(messages);
      if (!needsCompaction(this.entries(view), this.budget, INSTRUCTION_TOKENS)) return view;
      if (this.failed) return this.fallback(view);
      return await this.compact(view, signal);
    } catch {
      return messages;
    }
  }

  private view(messages: AgentMessage[]): AgentMessage[] {
    if (!this.summary || !this.keepFrom) return messages;
    const i = messages.indexOf(this.keepFrom);
    return i < 0 ? messages : [this.summary, ...messages.slice(i)];
  }

  private async compact(view: AgentMessage[], signal?: AbortSignal): Promise<AgentMessage[]> {
    const entries = this.entries(view);
    const start = compactionStart(entries, this.budget);
    this.o.onCompacting();
    const summary = start === undefined ? undefined : await this.ask(view, start, signal);
    if (summary === undefined || start === undefined) {
      if (!signal?.aborted) this.failed = true;
      this.o.onCompacted({});
      return this.fallback(view);
    }
    const now = (this.o.now ?? Date.now)();
    this.summary = { role: "user", content: [{ type: "text", text: summaryMessageText(summary) }], timestamp: now };
    this.keepFrom = view[start]!;
    this.since = now;
    this.o.onCompacted({ startMessageId: this.o.idOf(this.keepFrom), summary });
    const next = [this.summary, ...view.slice(start)];
    // 残した部分だけでも入らないときは、その中の古い結果も省く
    return needsCompaction(this.entries(next), this.budget, INSTRUCTION_TOKENS) ? this.fallback(next) : next;
  }

  /** 今の会話の末尾に指示を足して送る。空きが足りなければ、要約する部分の画像と結果を省いてから送る（キャッシュは効かない） */
  private async ask(view: AgentMessage[], start: number, signal?: AbortSignal): Promise<string | undefined> {
    // 省いた後は、省く前の実測値が使えないので見積もりだけで測る
    const room = (v: AgentMessage[], measured: boolean) => {
      const entries = this.entries(v);
      const used = measured ? conversationTokens(entries, this.budget) : this.budget.fixed + entries.reduce((n, e) => n + e.tokens, 0);
      return this.budget.window - used - INSTRUCTION_TOKENS;
    };
    let sent = view;
    let left = room(view, true);
    if (left < SUMMARY_MAX_TOKENS) left = room((sent = prune(view, start)), false);
    if (left < SUMMARY_MAX_TOKENS) left = room((sent = prune(view, view.length)), false);
    const instruction: UserMessage = { role: "user", content: [{ type: "text", text: COMPACTION_INSTRUCTION }], timestamp: Date.now() };
    try {
      const r = await this.o.call(
        { systemPrompt: this.o.systemPrompt, messages: [...(sent as Message[]), instruction], tools: this.o.tools },
        Math.max(SUMMARY_MAX_TOKENS, left),
        signal,
      );
      if (r.stopReason === "error" || r.stopReason === "aborted") return undefined;
      return readSummary(r.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join(""));
    } catch {
      return undefined;
    }
  }

  /** 要約できなかったとき。原文で残す部分より前の、道具の結果と画像を省く */
  private fallback(view: AgentMessage[]): AgentMessage[] {
    const entries = this.entries(view);
    const start = compactionStart(entries, this.budget) ?? entries.findLastIndex((e) => e.boundary);
    return start > 0 ? prune(view, start) : view;
  }

  private entries(view: AgentMessage[]): CompactionEntry[] {
    return view.map((m) => {
      const msg = m as Message;
      const summary = m === this.summary || this.o.isSummary(m);
      const measured =
        msg.role === "assistant" && msg.usage?.totalTokens > 0 && msg.timestamp >= this.since && msg.stopReason !== "error" && msg.stopReason !== "aborted"
          ? msg.usage.totalTokens
          : undefined;
      return {
        role: msg.role,
        tokens: messageTokens(msg),
        ...(measured !== undefined ? { measured } : {}),
        boundary: msg.role !== "toolResult" && !summary && this.o.idOf(m) !== undefined,
        ...(summary ? { summary: true } : {}),
      };
    });
  }
}

function messageTokens(m: Message): number {
  switch (m.role) {
    case "user":
      return 40 + (typeof m.content === "string" ? estimateTokens(m.content) : m.content.reduce((n, c) => n + (c.type === "text" ? estimateTokens(c.text) : IMAGE_TOKENS), 0));
    case "toolResult":
      return 10 + m.content.reduce((n, c) => n + (c.type === "text" ? estimateTokens(c.text) : IMAGE_TOKENS), 0);
    case "assistant":
      return (
        5 +
        m.content.reduce((n, c) => {
          if (c.type === "text") return n + estimateTokens(c.text);
          if (c.type === "thinking") return n + estimateTokens(c.thinking);
          return n + estimateTokens(c.name + JSON.stringify(c.arguments ?? {}));
        }, 0)
      );
  }
}

/** upto より前の、道具の結果とユーザーの画像を短い印に置き換える。元のメッセージは変えない */
export function prune(view: AgentMessage[], upto: number): AgentMessage[] {
  return view.map((m, i) => {
    if (i >= upto) return m;
    const msg = m as Message;
    if (msg.role === "toolResult") {
      if (msg.content.length === 1 && msg.content[0]!.type === "text" && msg.content[0]!.text === PRUNED_RESULT) return m;
      return { ...msg, content: [{ type: "text", text: PRUNED_RESULT }] } satisfies ToolResultMessage;
    }
    if (msg.role === "user" && typeof msg.content !== "string" && msg.content.some((c) => c.type === "image")) {
      return { ...msg, content: msg.content.map((c) => (c.type === "image" ? { type: "text" as const, text: PRUNED_IMAGE } : c)) } satisfies UserMessage;
    }
    return m;
  });
}
