import {
  defaultTimezone,
  formatTimestamp,
  invalid,
  isOutsider,
  messageText,
  type AgentKind,
  type ChatMessage,
  type ConversationSearch,
  type MessageAuthor,
  type SearchScope,
  type ToolDefinition,
  type ToolDriver,
} from "@karakuri/core";

/** 探す会話。設定で選ぶ */
type Range = "chat" | "bot" | "both";
const RANGES: { value: Range; label: string }[] = [
  { value: "chat", label: "チャットだけ" },
  { value: "bot", label: "Bot の会話だけ" },
  { value: "both", label: "チャットと Bot の会話" },
];
const KINDS: Record<Range, AgentKind[]> = { chat: ["chat"], bot: ["bot"], both: ["chat", "bot"] };
const PLACE: Record<Range, string> = { chat: "話題ごとのチャット", bot: "Bot の会話", both: "話題ごとのチャットと Bot の会話" };

const MAX_HITS = 20;
const MAX_AROUND = 20;
const MAX_MESSAGE_CHARS = 1_500;

const SEARCH = "search_conversations";
const READ = "read_conversation";

function definitions(range: Range): ToolDefinition[] {
  return [
    {
      name: SEARCH,
      label: "会話を言葉で探す",
      defaultAction: "allow",
      description:
        `${PLACE[range]}から、言葉がそのまま入っている発言を探す（新しい順）。長期記憶（recall）とは別のもので、意味の近さでは探さない。` +
        "名前・番号・決まった言い回しのように、文字どおりに探したいときに使う。前後を読むには、結果の session と message を read_conversation に渡す。",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "探す言葉。空白で区切ると、すべてを含む発言を探す" },
          limit: { type: "integer", minimum: 1, maximum: MAX_HITS, description: `出す数。既定は 10、最大 ${MAX_HITS}` },
        },
        required: ["query"],
      },
    },
    {
      name: READ,
      label: "会話を読む",
      defaultAction: "allow",
      description: "search_conversations で見つけた発言の前後を読む。",
      inputSchema: {
        type: "object",
        properties: {
          session: { type: "string", description: "search_conversations の結果の session" },
          message: { type: "string", description: "search_conversations の結果の message" },
          before: { type: "integer", minimum: 0, maximum: MAX_AROUND, description: "前の発言をいくつ読むか。既定は 5" },
          after: { type: "integer", minimum: 0, maximum: MAX_AROUND, description: "後の発言をいくつ読むか。既定は 5" },
        },
        required: ["session", "message"],
      },
    },
  ];
}

const rangeOf = (config: Record<string, unknown>): Range => (RANGES.some((r) => r.value === config.range) ? (config.range as Range) : "chat");

function count(v: unknown, name: string, def: number, max: number, min = 0): number {
  if (v === undefined || v === null) return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw invalid(`${name} は ${min} 以上 ${max} 以下の整数で指定してください`);
  return n;
}

function speaker(m: ChatMessage, kind: AgentKind, title: string): string {
  if (m.role === "assistant") return kind === "bot" ? title : "アシスタント";
  const a: MessageAuthor | undefined = m.author;
  if (!a || a.type === "user") return "ユーザー";
  if (a.type === "agent") return `${a.name}（Bot）`;
  if (a.type === "channel") return `外部チャット「${a.senderName ?? a.name}」`;
  return a.scheduleId ? `予定「${a.name}」` : `知らせ「${a.name}」`;
}

const clip = (text: string) => (text.length > MAX_MESSAGE_CHARS ? `${text.slice(0, MAX_MESSAGE_CHARS)}…（省略）` : text);

/** 話題ごとのチャットと Bot の会話を、言葉で探して読む。長期記憶とは別に、文字どおりに探す */
export function conversationTools(o: {
  search: Pick<ConversationSearch, "search" | "around">;
  /** 今の実行のきっかけ。本人以外が発端の実行では断る */
  origin(agentId: string): Promise<MessageAuthor | undefined>;
  timezone?: () => Promise<string | undefined>;
}): ToolDriver {
  const reply = (text: string) => ({ content: [{ type: "text" as const, text }] });
  return {
    kind: "conversations",
    needsAgent: true,
    label: "会話の検索",
    description: "過去の会話を、言葉で探して読む",
    multiple: false,
    system: true,
    fields: [{ name: "range", label: "探す会話", type: "select", required: true, options: RANGES, hint: "Bot の会話は、長期記憶の「過去の会話を探す」でも探せます" }],
    parseConfig: (raw) => {
      const v = (raw as { range?: unknown } | undefined)?.range;
      if (v !== undefined && !RANGES.some((r) => r.value === v)) throw invalid("探す会話は chat・bot・both のどれかにしてください");
      return { range: v ?? "chat" };
    },
    discover: async (p) => definitions(rangeOf(p.config)),
    execute: async (p, tool, raw, ctx) => {
      if (tool !== SEARCH && tool !== READ) throw invalid(`'${tool}' という道具はありません`);
      if (isOutsider(await o.origin(ctx.agentId)))
        throw invalid("外部チャットや外からの知らせで始まった実行では、過去の会話は探せません。本人に、karakuri の画面から聞いてもらってください");
      const a = (raw ?? {}) as Record<string, unknown>;
      const scope: SearchScope = { kinds: KINDS[rangeOf(p.config)], nsfw: false };
      const tz = (await o.timezone?.()) || defaultTimezone();
      const when = (m: ChatMessage) => formatTimestamp(m.receivedAt ?? m.createdAt, tz);

      if (tool === SEARCH) {
        const query = typeof a.query === "string" ? a.query.trim() : "";
        if (!query) throw invalid("query に探す言葉を書いてください");
        const hits = await o.search.search(query, scope, count(a.limit, "limit", 10, MAX_HITS, 1));
        if (!hits.length) return reply(`「${query}」を含む発言は見つかりませんでした`);
        return reply(
          hits
            .map((h) => `- session: ${h.sessionId} / message: ${h.messageId}\n  ${formatTimestamp(h.createdAt, tz)}・${h.kind === "bot" ? `Bot「${h.title}」の会話` : `チャット「${h.title}」`}\n  ${h.snippet}`)
            .join("\n"),
        );
      }

      const session = typeof a.session === "string" ? a.session.trim() : "";
      const message = typeof a.message === "string" ? a.message.trim() : "";
      if (!session || !message) throw invalid("session と message に、search_conversations の結果の値を入れてください");
      const r = await o.search.around(session, message, scope, { before: count(a.before, "before", 5, MAX_AROUND), after: count(a.after, "after", 5, MAX_AROUND) });
      const lines = r.messages.flatMap((m) => {
        if (m.role === "tool") return [];
        const text = messageText(m).trim();
        if (!text) return [];
        return [`${m.id === message ? "▶ " : ""}[${when(m)}] ${speaker(m, r.session.kind, r.title)}：\n${clip(text)}`];
      });
      return reply([`${r.session.kind === "bot" ? `Bot「${r.title}」の会話` : `チャット「${r.title}」`}（▶ が見つけた発言）`, ...lines].join("\n\n"));
    },
  };
}
