// グループの共有フォルダの、画面に依らない部分
import { MAIN_GROUP_ID, type AgentProfile, type BotGroup, type BotView, type ShareView } from "./api";

/** その Bot がメインを務めるグループ。メインでなければ undefined。共有フォルダは、メインの Bot のメニューに出す */
export function ledGroup(bot: Pick<AgentProfile, "id" | "groupId">, groups: BotGroup[], mainBotId?: string): BotGroup | undefined {
  const group = groups.find((g) => g.id === bot.groupId);
  return group && (group.id === MAIN_GROUP_ID ? mainBotId : group.leadBotId) === bot.id ? group : undefined;
}

type Bots = Pick<BotView, "id" | "name">[];
const nameOf = (id: string, bots: Bots) => bots.find((b) => b.id === id)?.name ?? id;

/** 「メールマン → 経理マン・読むだけ」 */
export const shareSummary = (s: Pick<ShareView, "ownerId" | "to" | "access">, bots: Bots): string =>
  `${nameOf(s.ownerId, bots)} → ${s.to ? s.to.map((id) => nameOf(id, bots)).join("、") : "全員"}・${s.access === "write" ? "読み書き" : "読むだけ"}`;

/** 相手に選べる Bot。共有した Bot と、常に触れるメインの Bot は除く */
export const shareTargets = (s: Pick<ShareView, "ownerId" | "groupId">, bots: BotView[], mainId?: string): BotView[] =>
  bots.filter((b) => b.groupId === s.groupId && b.id !== s.ownerId && b.id !== mainId).sort((a, b) => a.name.localeCompare(b.name, "ja"));
