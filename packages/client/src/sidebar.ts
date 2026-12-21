// 左メニューの検索と、Bot の印（実行中・返事待ち・失敗・新着）。Web とアプリで同じにする
import type { BotView, Session } from "./api";

/** 名前のないチャットの表示 */
export const UNTITLED_CHAT = "新しいチャット";

/** 左メニューに出すチャット。NSFW の印が付いたものは、表示を切り替えたときだけ出す */
export function visibleSessions(sessions: Session[], showNsfw: boolean): Session[] {
  return showNsfw ? sessions : sessions.filter((s) => !s.nsfw);
}

/** Bot は名前と説明、チャットは題名で探す。空の検索なら null */
export function searchSidebar(query: string, bots: BotView[], sessions: Session[]): { bots: BotView[]; sessions: Session[] } | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const hit = (text?: string) => !!text?.toLowerCase().includes(q);
  return {
    bots: bots.filter((b) => hit(b.name) || hit(b.description)),
    sessions: sessions.filter((s) => hit(s.title || UNTITLED_CHAT)),
  };
}

/** 承認と質問。返事を待っているもの */
type Asking = { agentId?: string; sessionId?: string };

export interface BotMark {
  /** 承認か質問の返事を待っている */
  asking: boolean;
  /** 実行中か、順番待ちがある。返事待ちのときは出さない */
  running: boolean;
  /** 新着があり、そのうちに失敗がある */
  failed: boolean;
  /** 新着。失敗のときは出さない */
  unread: boolean;
}

/** 何体かの Bot をまとめた印。開いている Bot の新着は hideUnread で消す */
export function botMark(bots: BotView[], asking: Asking[], hideUnread = false): BotMark {
  const states = bots.map((b) => b.state);
  const isAsking = asking.some((a) => bots.some((b) => b.id === a.agentId));
  const unread = !hideUnread && states.some((s) => s.unread);
  const failed = unread && states.some((s) => s.unread && !!s.error);
  return { asking: isAsking, running: !isAsking && states.some((s) => s.running || s.waiting > 0), failed, unread: unread && !failed };
}

/** チャットが返事を待っているか */
export const sessionAsking = (sessionId: string, asking: Asking[]) => asking.some((a) => a.sessionId === sessionId);

/** 止められる Bot があるか（「すべての Bot を止める」を出す） */
export const anyBotBusy = (bots: BotView[]) => bots.some((b) => b.state.running || b.state.waiting > 0);
