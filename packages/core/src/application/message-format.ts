// モデルに渡すメッセージの形式。タグへの変換はこのファイルだけで行う。
// 同じデータからは必ず同じ文字列を作ること（変わると、そこから後ろのプロンプトキャッシュが無効になる）。
import type { ChatMessage, MessageAuthor } from "../domain/types.js";

export const defaultTimezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export const MESSAGE_FORMAT_GUIDE = [
  "# メッセージの形式",
  "届くメッセージは <message> で囲まれています。from は送信者の種類（user はユーザー、bot はほかの Bot）、at は受信日時です。",
  'mode="voice" が付いたメッセージは音声通話での発言です。耳で聞いてすぐ分かるよう、前置き・長文の列挙・Markdown 記号や URL の読み上げは省き、結論と要点だけを短く自然な話し言葉（原則 1〜3 文程度）で返答してください。詳しく聞かれたときだけ詳しく答えてください。',
  'mode="voice" でユーザーが通話を終える意図（「終わり」「もう大丈夫」「通話終了」「ありがとう、バイバイ」「おやすみ」など）を示したときは、短い締めの返答の末尾に必ず [[END_SESSION]] を付けてください。会話を続けるときは絶対に付けないでください。',
  "返答は本文だけを書き、<message> は付けないでください。",
].join("\n");

/** ブロックとして使うタグ名。本文に現れたら無害化する */
const BLOCK_TAGS = ["message", "recall"];
const BLOCK_TAG_RE = new RegExp(`<(?=\\s*/?\\s*(?:${BLOCK_TAGS.join("|")})(?![\\w-]))`, "gi");

const escapeBody = (s: string) => s.replace(BLOCK_TAG_RE, "&lt;");
const escapeAttr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\s+/g, " ");

export const weekday = (y: number, m: number, d: number) => "日月火水木金土"[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]!;

const formatters = new Map<string, Intl.DateTimeFormat>();

/** 2026-12-16T21:30:00+09:00（水） */
export function formatTimestamp(iso: string, timezone: string): string {
  let f = formatters.get(timezone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      timeZoneName: "longOffset",
    });
    formatters.set(timezone, f);
  }
  const p = Object.fromEntries(f.formatToParts(new Date(iso)).map((x) => [x.type, x.value])) as Record<string, string>;
  const offset = p.timeZoneName!.replace("GMT", "") || "+00:00";
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${offset}（${weekday(Number(p.year), Number(p.month), Number(p.day))}）`;
}

/** 値のない属性は書かない（後から属性を足しても、過去のメッセージの文字列を変えないため） */
export function renderMessage(m: { text: string; author?: MessageAuthor; receivedAt: string; recall?: string; voice?: boolean }, timezone: string): string {
  const a = m.author?.type === "agent" ? m.author : undefined;
  const e = m.author?.type === "event" ? m.author : undefined;
  const ch = m.author?.type === "channel" ? m.author : undefined;
  const attrs: [string, string | undefined][] = [
    ["from", a ? "bot" : e ? "event" : ch ? "channel" : "user"],
    ["id", a?.agentId ?? ch?.senderId],
    ["name", a?.name ?? e?.name ?? ch?.senderName ?? ch?.name],
    ["kind", a && (a.reply ? "reply" : a.expectsReply === false ? "notice" : "request")],
    ["mode", m.voice ? "voice" : undefined],
    ["at", formatTimestamp(m.receivedAt, timezone)],
  ];
  const head = attrs.flatMap(([k, v]) => (v === undefined ? [] : [`${k}="${escapeAttr(v)}"`])).join(" ");
  const message = `<message ${head}>\n${escapeBody(m.text)}\n</message>`;
  // 添えた記録は、メッセージの前に置く。記録の中からメッセージや記録を装えないよう、本文と同じく無害化する
  return m.recall ? `<recall>\n${escapeBody(m.recall)}\n</recall>\n${message}` : message;
}

/**
 * 保存済みのメッセージを、モデルに渡す形にする（user 以外はそのまま）。
 * withRecall が false なら、添えた記録を出さない（本人以外が発端の実行に、過去の記録を見せないため）
 */
export function forModel(m: ChatMessage, timezone: string, withRecall = true): ChatMessage {
  if (m.role !== "user") return m;
  const recall = withRecall ? m.recall : undefined;
  return {
    ...m,
    parts: m.parts.map((p) =>
      p.type === "text"
        ? {
            ...p,
            text: renderMessage(
              {
                text: p.text,
                author: m.author,
                receivedAt: m.receivedAt ?? m.createdAt,
                ...(recall ? { recall } : {}),
                ...(m.meta.voice ? { voice: true } : {}),
              },
              timezone,
            ),
          }
        : p,
    ),
  };
}
