// モデルに渡す会話の範囲を決める（純粋関数のみ）
import { isDisplayOnly, isPosted, type ChatMessage, type ModelConfig, type Part, type ProviderConfig, type Session } from "../domain/types.js";
import type { ResolvedAgentSpec } from "../ports/index.js";
import { isLoopback } from "../util/loopback.js";
import { summaryMessageText } from "./chat-compaction.js";

/** 1 やりとり = 1 回の実行。届いたメッセージから最終回答まで（ツール呼び出しと途中の追加も含む） */
export const KEEP_EXCHANGES = 10;
/** 返信の後に裏で切り詰める */
const SOFT = { exchanges: 20, ratio: 0.6 };
/** 次の返信の前に切り詰める */
const HARD = { exchanges: 30, ratio: 0.8 };
/** 残す会話がコンテキスト長に占める割合の上限 */
const KEEP_RATIO = 0.3;
/** 手元のマシンで動くモデルは、もっと長く読めても、重くならないようこの長さを基準に切り詰める */
const LOCAL_WINDOW = 32_768;
export const IMAGE_TOKENS = 1_500;

/** おおよそのトークン数。ASCII は 4 文字、それ以外は 1 文字を 1 トークンとみなす（多めの見積もり） */
export function estimateTokens(s: string): number {
  let ascii = 0;
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) < 128) ascii++;
  return Math.ceil(ascii / 4) + (s.length - ascii);
}

/** start から、見積もりが maxTokens に収まるところまで。近くに行の境目があればそこで切る */
export function sliceText(text: string, start: number, maxTokens: number): { text: string; end: number } {
  const isLow = (i: number) => i < text.length && text.charCodeAt(i) >= 0xdc00 && text.charCodeAt(i) <= 0xdfff;
  if (isLow(start)) start++;
  let end = start;
  for (let used = 0; end < text.length && (used += text.charCodeAt(end) < 128 ? 0.25 : 1) <= maxTokens; ) end++;
  if (end < text.length) {
    const line = text.lastIndexOf("\n", end - 1) + 1;
    if (line > start + (end - start) * 0.8) end = line;
    else if (isLow(end)) end--;
  }
  return { text: text.slice(start, end), end };
}

/** 切り詰めの基準にするコンテキスト長 */
export const effectiveWindow = (model: ModelConfig, provider: ProviderConfig) =>
  isLoopback(provider.baseUrl) ? Math.min(model.contextWindow, LOCAL_WINDOW) : model.contextWindow;

function partTokens(p: Part): number {
  switch (p.type) {
    case "text":
    case "thinking":
      return estimateTokens(p.text);
    case "image":
      return IMAGE_TOKENS;
    case "toolCall":
      return estimateTokens(p.name + JSON.stringify(p.args ?? {}));
    case "toolResult":
      return p.content.reduce((n, c) => n + partTokens(c), 0);
  }
}
/** user のメッセージはタグの分だけ増える */
const messageTokens = (m: ChatMessage) => m.parts.reduce((n, p) => n + partTokens(p), m.role === "user" ? 40 + (m.recall ? estimateTokens(m.recall) + 10 : 0) : 5);
const sum = (ms: ChatMessage[]) => ms.reduce((n, m) => n + messageTokens(m), 0);

/**
 * 切り詰めた後の会話。先頭のメッセージが見つからなければ全部を返す（画面にだけ出すものはモデルに渡さない）。
 * 要約があれば（チャットの compact）、先頭より前の代わりに要約を 1 件目に置く
 */
export function visibleHistory(history: ChatMessage[], context: Session["context"]): ChatMessage[] {
  // 先頭のメッセージが後からお知らせに変わっても見失わないよう、除く前の並びで探す
  const i = context ? history.findIndex((m) => m.id === context.startMessageId) : -1;
  const rest = history.slice(Math.max(i, 0)).filter((m) => !isDisplayOnly(m));
  if (!context || i < 0) return rest;
  if (context.summary === undefined) return rest;
  const summary: ChatMessage = {
    id: "",
    sessionId: history[i]!.sessionId,
    role: "user",
    parts: [{ type: "text", text: summaryMessageText(context.summary) }],
    meta: { compacted: true },
    createdAt: context.trimmedAt,
  };
  return [summary, ...rest];
}

export function splitExchanges(history: ChatMessage[]): ChatMessage[][] {
  const out: ChatMessage[][] = [];
  for (const m of history) {
    const last = out.at(-1);
    // プラグインが足した発言は、前のやりとりに含める
    if (last && (isPosted(m) || last[0]!.meta.runId === m.meta.runId)) last.push(m);
    else out.push([m]);
  }
  return out;
}

export interface ContextPlan {
  /** 返信の後に切り詰める */
  soft: boolean;
  /** 返信の前に切り詰める */
  hard: boolean;
  /** 切り詰めた後の先頭。これ以上減らせなければ undefined */
  startMessageId?: string;
}

export function planContext(p: { spec: ResolvedAgentSpec; history: ChatMessage[]; context: Session["context"] }, inputText = ""): ContextPlan {
  const { spec, history, context } = p;
  const window = effectiveWindow(spec.model, spec.provider);
  const exchanges = splitExchanges(history);

  const fixed = estimateTokens(spec.systemPrompt) + estimateTokens(JSON.stringify(spec.tools.map((t) => [t.name, t.description, t.inputSchema])));
  // 直近の応答の実測値と見積もりの大きい方。切り詰める前の実測値は使わない
  const i = history.findLastIndex((m) => m.role === "assistant" && !!m.meta.usage && (!context || m.createdAt > context.trimmedAt));
  const measured = i < 0 ? 0 : history[i]!.meta.usage!.totalTokens + sum(history.slice(i + 1));
  const tokens = Math.max(fixed + sum(history), measured) + estimateTokens(inputText);

  let keep = 0;
  let kept = 0;
  for (const ex of [...exchanges].reverse()) {
    const n = sum(ex);
    if (keep >= KEEP_EXCHANGES || (keep >= 1 && kept + n > window * KEEP_RATIO)) break;
    keep++;
    kept += n;
  }
  // 見積もりより実測がずっと大きいときは、残せる計算でも半分にする
  if (keep === exchanges.length && tokens > window * SOFT.ratio) keep = Math.floor(exchanges.length / 2);
  if (keep === exchanges.length || keep === 0) return { soft: false, hard: false };
  return {
    soft: exchanges.length >= SOFT.exchanges || tokens > window * SOFT.ratio,
    hard: exchanges.length >= HARD.exchanges || tokens > window * HARD.ratio,
    startMessageId: exchanges[exchanges.length - keep]![0]!.id,
  };
}

/** 永続コンテキストを変えずに、この 1 回の実行のコンテキスト上限に収まる末尾だけを切り出す（Bot の一時モデル変更用） */
export function fitHistoryInMemory(p: { spec: ResolvedAgentSpec; history: ChatMessage[]; context: Session["context"] }, inputText = ""): ChatMessage[] {
  const { spec, history } = p;
  if (!history.length) return history;
  const window = effectiveWindow(spec.model, spec.provider);
  const fixed = estimateTokens(spec.systemPrompt) + estimateTokens(JSON.stringify(spec.tools.map((t) => [t.name, t.description, t.inputSchema])));
  const outputReserve = spec.params.maxTokens ?? spec.model.maxTokens;
  const inputTokens = estimateTokens(inputText) + 40;
  const budget = Math.max(0, window - fixed - outputReserve - inputTokens);

  const exchanges = splitExchanges(history);
  let keep = 0;
  let kept = 0;
  for (const ex of [...exchanges].reverse()) {
    const n = sum(ex);
    if (kept + n > budget) break;
    keep++;
    kept += n;
  }
  if (keep === exchanges.length) return history;
  if (keep === 0) return [];
  return exchanges.slice(exchanges.length - keep).flat();
}
