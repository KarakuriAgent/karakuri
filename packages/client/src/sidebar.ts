// 左メニューの検索と、Bot の印（実行中・返事待ち・失敗・新着）。Web とアプリで同じにする
import { MAIN_GROUP_ID, type Api, type BotGroup, type BotView, type ConversationHit, type Session } from "./api";
import { timeLabel } from "./time";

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

/** 左メニューの上に、メイングループのメインの Bot に続けて並べる、ほかのグループのメインの Bot。グループの順 */
export function groupLeads(groups: BotGroup[], bots: BotView[]): { group: BotGroup; bot: BotView }[] {
  return [...groups]
    .sort((a, b) => a.order - b.order)
    .flatMap((group) => {
      const bot = group.leadBotId && bots.find((b) => b.id === group.leadBotId && b.groupId === group.id);
      return bot ? [{ group, bot }] : [];
    });
}

/** 開いたときに左メニューで開いておくグループ。各グループのメインの Bot は最初のメニューに出ているので開かない */
export function initialGroupId(botId: string | undefined, groups: BotGroup[], bots: BotView[], mainBotId?: string): string | undefined {
  if (!botId || botId === mainBotId || groupLeads(groups, bots).some((l) => l.bot.id === botId)) return undefined;
  return bots.find((b) => b.id === botId)?.groupId;
}

/** グループの中の Bot の並び。メインが先頭、あとは名前の順 */
export function groupMembers(group: BotGroup, bots: BotView[], mainBotId?: string): BotView[] {
  const first = (b: BotView) => Number(b.id === mainBotId || b.id === group.leadBotId);
  return bots.filter((b) => b.groupId === group.id).sort((a, b) => first(b) - first(a) || a.name.localeCompare(b.name, "ja"));
}

/** Bot の編集画面の「メインの Bot にする」を保存する。変わっていなければ何もしない */
export async function saveGroupMain(
  api: Pick<Api, "updateSettings" | "updateGroup">,
  group: BotGroup | undefined,
  botId: string,
  main: boolean,
  mainBotId?: string,
): Promise<void> {
  if (!group) return;
  if (group.id === MAIN_GROUP_ID) {
    // メイングループのメインは外せない。別の Bot を選んで替える
    if (main && mainBotId !== botId) await api.updateSettings({ mainBotId: botId });
  } else if (main !== (group.leadBotId === botId)) await api.updateGroup(group.id, { leadBotId: main ? botId : null });
}

/** 会話の中の 1 つの発言へ飛ぶ URL の、発言の ID を入れる項目（?m=） */
export const MESSAGE_PARAM = "m";

/** 検索の結果を開く URL。その発言の位置まで飛ぶ */
export const hitPath = (h: Pick<ConversationHit, "kind" | "sessionId" | "agentId" | "messageId">) =>
  `${h.kind === "bot" ? `/b/${encodeURIComponent(h.agentId)}` : `/c/${encodeURIComponent(h.sessionId)}`}?${MESSAGE_PARAM}=${encodeURIComponent(h.messageId)}`;

/** 検索の結果の発言者 */
export function hitSpeaker(h: Pick<ConversationHit, "role" | "kind" | "title" | "author">): string {
  if (h.role === "assistant") return h.kind === "bot" ? h.title : "アシスタント";
  const a = h.author;
  if (!a || a.type === "user") return "あなた";
  if (a.type === "agent") return a.name;
  if (a.type === "channel") return a.senderName ?? a.name;
  return a.name;
}

/** 検索の結果の日時。今日なら時刻だけ */
export const hitTime = (h: Pick<ConversationHit, "createdAt">, now = new Date()) => timeLabel({ createdAt: h.createdAt, meta: {} }, undefined, now) ?? "";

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

/** 承認・質問・会話のカードの、どれかの返事を待っている Bot があるか */
export const botsAsking = (bots: BotView[], asking: Asking[]) => bots.some((b) => b.state.asking || asking.some((a) => a.agentId === b.id));

/** 何体かの Bot をまとめた印。開いている Bot の新着は hideUnread で消す */
export function botMark(bots: BotView[], asking: Asking[], hideUnread = false): BotMark {
  const states = bots.map((b) => b.state);
  const isAsking = botsAsking(bots, asking);
  const unread = !hideUnread && states.some((s) => s.unread);
  const failed = unread && states.some((s) => s.unread && !!s.error);
  return { asking: isAsking, running: !isAsking && states.some((s) => s.running || s.waiting > 0), failed, unread: unread && !failed };
}

/** チャットが返事を待っているか */
export const sessionAsking = (sessionId: string, asking: Asking[]) => asking.some((a) => a.sessionId === sessionId);

/** 止められる Bot があるか（「すべての Bot を止める」を出す） */
export const anyBotBusy = (bots: BotView[]) => bots.some((b) => b.state.running || b.state.waiting > 0);
