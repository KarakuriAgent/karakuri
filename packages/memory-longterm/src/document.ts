// 1 回の実行（run）の会話を、索引に入れる文章にする。同じメッセージからは必ず同じ文章を作る
import { formatTimestamp, type ChatMessage, type MessageAuthor } from "@karakuri/core";

/** 1 つの塊の長さの目安（文字） */
export const CHUNK_CHARS = 1_200;

export interface RunText {
  runId: string;
  sessionId: string;
  /** 実行の始まり（最初のメッセージが届いた日時） */
  at: string;
  /** 外部チャット窓口から始まった実行か */
  external: boolean;
  /** 行の並び。塊に分けるときは行の境目で分ける */
  lines: string[];
}

export function authorLabel(a: MessageAuthor | undefined): string {
  if (!a || a.type === "user") return "ユーザー";
  if (a.type === "agent") return `Bot「${a.name}」`;
  if (a.type === "event") return `知らせ「${a.name}」`;
  return `外部チャット「${a.senderName ?? a.senderId}」（${a.name}）`;
}

/** 道具の結果と思考は入れない。道具は、使ったことだけを残す */
export function runText(messages: ChatMessage[], botName: string): RunText | undefined {
  const first = messages[0];
  const runId = first?.meta.runId;
  if (!first || !runId) return undefined;
  const lines: string[] = [];
  for (const m of messages) {
    if (m.meta.silent) continue;
    if (m.role === "user") {
      const text = m.parts.flatMap((p) => (p.type === "text" ? [p.text.trim()] : p.type === "image" ? ["（画像）"] : [])).filter(Boolean).join("\n");
      if (text) lines.push(`${authorLabel(m.author)}: ${text}`);
    } else if (m.role === "assistant") {
      const text = m.parts.flatMap((p) => (p.type === "text" && p.text.trim() ? [p.text.trim()] : [])).join("\n");
      const tools = [...new Set(m.parts.flatMap((p) => (p.type === "toolCall" ? [p.name] : [])))];
      if (text) lines.push(`${botName}: ${text}`);
      if (tools.length) lines.push(`（${botName}が道具 ${tools.join("、")} を使った）`);
    }
  }
  if (!lines.length) return undefined;
  return {
    runId,
    sessionId: first.sessionId,
    at: first.receivedAt ?? first.createdAt,
    external: first.role === "user" && first.author?.type === "channel",
    lines,
  };
}

/** 行の境目で、だいたい CHUNK_CHARS ごとに分ける。長すぎる 1 行は途中で切る */
export function chunk(lines: string[], size = CHUNK_CHARS): string[] {
  const out: string[] = [];
  let cur = "";
  const flush = () => {
    if (cur) out.push(cur);
    cur = "";
  };
  for (const line of lines) {
    for (let i = 0; i < line.length || i === 0; i += size) {
      const piece = line.slice(i, i + size);
      if (cur && cur.length + 1 + piece.length > size) flush();
      cur = cur ? `${cur}\n${piece}` : piece;
      if (line.length <= size) break;
    }
  }
  flush();
  return out;
}

/** 塊の頭に付ける、いつ・どこでの会話か */
export function heading(at: string, place: string, timezone: string): string {
  return `${formatTimestamp(at, timezone).replace(/:\d\d(?=[+-]\d\d:\d\d|Z)/, "")} ${place}`;
}
