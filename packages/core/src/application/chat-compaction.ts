// チャットの compact（純粋関数と文言のみ）。会話がコンテキスト長に入らなくなりそうなときだけ、古い部分を要約に置き換える
// Bot Chat は使わない（Bot は context-window.ts の切り詰めと中期記憶で扱う）

/** 要約の出力に取っておく長さ */
export const SUMMARY_MAX_TOKENS = 4_096;
/** 普段の応答の出力に取っておく長さの上限（コンテキスト長に対する割合） */
const OUTPUT_RESERVE_RATIO = 0.25;
/** 要約の後に原文のまま残す長さの上限（コンテキスト長に対する割合） */
const KEEP_RATIO = 0.3;

/** 要約を頼む指示。今の会話の末尾に足して送る（先頭側を変えないので、読み込み済みのキャッシュが効く） */
export const COMPACTION_INSTRUCTION = [
  "<compaction-request>",
  "会話が長くなり、このままではコンテキストに入らなくなります。ここまでの会話を、作業を続けるためのメモとして要約してください。ツールは使わず、要約だけを出力してください。",
  "",
  "含めること：",
  "- ユーザーから頼まれたこと（細かい指定や条件も含めて）",
  "- これまでにやったことと、その結果分かったこと（ファイル名・パス・URL・数値・画面の状態など、続きに必要な具体的な情報）",
  "- 今どこまで進んでいて、何が残っているか",
  "- ユーザーとの間で決まったこと、避けるべきこと",
  "",
  "商品名・人名・地名・ファイル名・URL・数値などは、会話に出てきた表記のとおりに写してください。言い換えたり、補ったりしないでください。",
  "</compaction-request>",
].join("\n");

const OPEN = "<summary>";
const CLOSE = "</summary>";

/** モデルに渡す要約のメッセージ。保存した要約から、毎回同じ文字列を作る（キャッシュのため） */
export function summaryMessageText(summary: string): string {
  const body = summary.trim().replaceAll("<summary", "&lt;summary").replaceAll("</summary", "&lt;/summary");
  return [OPEN, "会話が長くなったため、ここより前のやりとりを次の要約に置き換えました。", "", body, CLOSE].join("\n");
}

/** モデルの出力から要約を取り出す。空なら undefined */
export function readSummary(text: string): string | undefined {
  const t = text
    .replace(/^\s*<summary>\s*/, "")
    .replace(/\s*<\/summary>\s*$/, "")
    .trim();
  return t || undefined;
}

/** 会話の 1 メッセージ。エンジンの形から作る */
export interface CompactionEntry {
  role: "user" | "assistant" | "toolResult";
  /** 見積もり */
  tokens: number;
  /** この応答の時点の実測（入力と出力の合計）。信用できないものは入れない */
  measured?: number;
  /** ここから後ろを残せるか（保存済みの ID があり、ツールの結果ではない） */
  boundary: boolean;
  /** 前に作った要約 */
  summary?: boolean;
}

export interface CompactionBudget {
  /** 基準にするコンテキスト長 */
  window: number;
  /** システムプロンプトとツール定義の見積もり */
  fixed: number;
  /** 普段の応答の出力の上限 */
  maxOutput: number;
}

/**
 * 今の会話の長さ。実測があれば、それと後ろの見積もりの和。なければ全体の見積もり。
 * 見積もりは多め（日本語は 1 文字 1 トークン）なので、実測があるときに混ぜると、入るのに早く要約してしまう
 */
export function conversationTokens(entries: CompactionEntry[], b: Pick<CompactionBudget, "fixed">): number {
  const i = entries.findLastIndex((e) => e.measured !== undefined);
  if (i < 0) return b.fixed + entries.reduce((n, e) => n + e.tokens, 0);
  return entries[i]!.measured! + entries.slice(i + 1).reduce((n, e) => n + e.tokens, 0);
}

/** 普段の応答と要約の出力が入らなくなりそうなら true。要約を頼む分の空きを残して判定する */
export function needsCompaction(entries: CompactionEntry[], b: CompactionBudget, instructionTokens: number): boolean {
  const reserve = Math.min(b.maxOutput, Math.floor(b.window * OUTPUT_RESERVE_RATIO));
  return conversationTokens(entries, b) + reserve + SUMMARY_MAX_TOKENS + instructionTokens > b.window;
}

/**
 * 原文のまま残す先頭の位置。コンテキスト長の 3 割に収まる範囲で、なるべく多く残す。
 * 収まらなくても、最後の境目からは残す。要約する部分（前の要約だけ、は除く）がなければ undefined
 */
export function compactionStart(entries: CompactionEntry[], b: Pick<CompactionBudget, "window">): number | undefined {
  const limit = b.window * KEEP_RATIO;
  let kept = 0;
  let start: number | undefined;
  for (let i = entries.length - 1; i >= 1; i--) {
    kept += entries[i]!.tokens;
    if (!entries[i]!.boundary) continue;
    if (start !== undefined && kept > limit) break;
    start = i;
  }
  if (start === undefined) return undefined;
  if (!entries.slice(0, start).some((e) => !e.summary)) return undefined;
  return start;
}
