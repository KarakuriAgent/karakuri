// 会話の検索。左メニューの検索と、Bot の道具「会話の検索」で使う。長期記憶（意味の近さで探す）とは別に、言葉がそのまま入った発言を探す
import { invalid, notFound } from "../domain/errors.js";
import type { AgentKind, ChatMessage, MessageAuthor, Session } from "../domain/types.js";
import type { Stores } from "../ports/index.js";

export const SEARCH_MAX_QUERY = 200;
const MAX_TERMS = 8;
const UNTITLED = "新しいチャット";

export interface ConversationHit {
  sessionId: string;
  kind: AgentKind;
  /** チャットはチャット用エージェント、Bot の会話はその Bot */
  agentId: string;
  /** チャットの題名か、Bot の名前 */
  title: string;
  messageId: string;
  role: "user" | "assistant";
  author?: MessageAuthor;
  /** 見つかった語のまわりの本文 */
  snippet: string;
  createdAt: string;
}

/** 探す会話。nsfw は、NSFW の印が付いたチャットも含めるか */
export interface SearchScope {
  kinds: AgentKind[];
  nsfw: boolean;
}

/** 空白（全角を含む）で区切った語。同じ語は 1 つにする */
export function searchTerms(query: string): string[] {
  const q = query.trim();
  if ([...q].length > SEARCH_MAX_QUERY) throw invalid(`検索の言葉は ${SEARCH_MAX_QUERY} 文字までにしてください`);
  return [...new Set(q.split(/[\s\u3000]+/).filter(Boolean))].slice(0, MAX_TERMS);
}

export const messageText = (m: ChatMessage) => m.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n");

/** 最初に見つかった語のまわりを切り出す。改行は空白にする */
export function snippetOf(text: string, terms: string[], width = 120): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= width) return flat;
  const lower = flat.toLowerCase();
  const hits = terms.map((t) => lower.indexOf(t.toLowerCase())).filter((i) => i >= 0);
  const at = hits.length ? Math.min(...hits) : 0;
  const start = Math.max(0, Math.min(at - Math.floor(width / 3), flat.length - width));
  return `${start > 0 ? "…" : ""}${flat.slice(start, start + width)}${start + width < flat.length ? "…" : ""}`;
}

export class ConversationSearch {
  constructor(private readonly d: { stores: Pick<Stores, "sessions" | "messages" | "agents"> }) {}

  /** 範囲に入る会話と、その見出し */
  private async sessions(scope: SearchScope): Promise<Map<string, { session: Session; title: string }>> {
    const names = new Map((await this.d.stores.agents.list()).map((a) => [a.id, a.name]));
    const out = new Map<string, { session: Session; title: string }>();
    for (const s of await this.d.stores.sessions.list()) {
      if (!scope.kinds.includes(s.kind) || (s.nsfw && !scope.nsfw)) continue;
      out.set(s.id, { session: s, title: s.kind === "bot" ? (names.get(s.agentId) ?? s.agentId) : s.title || UNTITLED });
    }
    return out;
  }

  async search(query: string, scope: SearchScope, limit: number): Promise<ConversationHit[]> {
    const terms = searchTerms(query);
    if (!terms.length || !scope.kinds.length) return [];
    const sessions = await this.sessions(scope);
    const found = await this.d.stores.messages.search({ terms, sessionIds: [...sessions.keys()], limit });
    return found.flatMap((m) => {
      const s = sessions.get(m.sessionId);
      if (!s || m.role === "tool" || m.meta.silent) return [];
      return [
        {
          sessionId: m.sessionId,
          kind: s.session.kind,
          agentId: s.session.agentId,
          title: s.title,
          messageId: m.id,
          role: m.role,
          ...(m.author ? { author: m.author } : {}),
          snippet: snippetOf(messageText(m), terms),
          createdAt: m.receivedAt ?? m.createdAt,
        },
      ];
    });
  }

  /** 見つけた発言の前後。範囲の外の会話は、無いものとして扱う */
  async around(sessionId: string, messageId: string, scope: SearchScope, q: { before: number; after: number }): Promise<{ session: Session; title: string; messages: ChatMessage[] }> {
    const s = (await this.sessions(scope)).get(sessionId);
    if (!s) throw notFound("会話", sessionId);
    const messages = await this.d.stores.messages.around(sessionId, messageId, q);
    if (!messages) throw notFound("メッセージ", messageId);
    return { ...s, messages };
  }
}
