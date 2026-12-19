// 会話の 1 件を画面に出すときの決まり（純粋関数のみ）
import { stripIrodoriTags } from "@karakuri/core/irodori-tags";
import type { BotView, ChatMessage } from "./api";

type Part = ChatMessage["parts"][number];
type AgentAuthor = Extract<NonNullable<ChatMessage["author"]>, { type: "agent" }>;

const END_SESSION_TAG_RE = /\[\[?\s*END_SESSION\s*\]?\]/gi;

/** 音声の返答は、読み上げ用の表現タグを画面に出さない（英小文字で始まるものだけ。`[OK]` などは残す） */
export const replyText = (text: string, voice = false, streaming = false) => {
  const out = text.replace(END_SESSION_TAG_RE, "");
  return voice ? stripIrodoriTags(out, { lowercaseOnly: true, stripTrailingIncomplete: streaming }) : out.trimEnd();
};

export const textOfParts = (parts: Part[] = [], sep = "\n\n") => parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join(sep);

/** 返答の下に出す、使った量 */
export const usageText = (usage: NonNullable<ChatMessage["meta"]["usage"]> | undefined): string | undefined =>
  usage && usage.totalTokens > 0 ? `${usage.input.toLocaleString()} → ${usage.output.toLocaleString()} tok${usage.costUsd > 0 ? ` · $${usage.costUsd.toFixed(4)}` : ""}` : undefined;

export function durationJa(seconds: number): string {
  if (seconds < 60) return `${seconds}秒`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return s > 0 ? `${m}分${s}秒` : `${m}分`;
}

/** Bot からの発言の見出し */
export const agentMessageTitle = (author: AgentAuthor, bot?: Pick<BotView, "name">) =>
  `${bot?.name ?? author.name} からの${author.reply ? "返信" : author.expectsReply === false ? "連絡" : "依頼"}`;

/** 外のサーバーからの知らせと、予定の見出し */
export const eventMessageTitle = (author: Extract<NonNullable<ChatMessage["author"]>, { type: "event" }>) => (author.scheduleId ? `予定「${author.name}」` : `「${author.name}」からの知らせ`);

/** message_agent の宛先と中身。宛先は ID か名前（@ 付きでもよい） */
export function sentToAgent<B extends Pick<BotView, "id" | "name">>(args: unknown, bots: B[]): { bot?: B; title: string; text: string } {
  const a = (args ?? {}) as { target?: string; message?: string; expects_reply?: boolean };
  const want = String(a.target ?? "").trim().replace(/^@/, "").toLowerCase();
  const bot = bots.find((b) => b.id.toLowerCase() === want) ?? bots.find((b) => b.name.toLowerCase() === want);
  return { bot, title: `${bot?.name ?? a.target ?? "Bot"} に${a.expects_reply === false ? "連絡" : "依頼"}`, text: String(a.message ?? "") };
}

/** 長い文章は、最初は畳んでおく */
export const isLongText = (text: string) => text.length > 160 || text.split("\n").length > 4;

const two = (n: number) => String(n).padStart(2, "0");
/** 日時の入力欄は、時差のない手元の時刻で扱う */
export const toLocalDateTime = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
};
