import { type ToolApproval, type ToolQuestion } from "../lib/api";
import { navigate } from "../lib/router";
import { useApp } from "../lib/store";
import { Avatar } from "../components/Avatar";
import { QuestionCard } from "../chat/QuestionCard";
import { AskContext, ToolCard } from "../chat/ToolCard";

/** ほかの Bot が待っている承認と質問（古い順）。チャットの分は、そのチャットにだけ出す */
export function useWaitingBots(botId: string, enabled: boolean): (ToolApproval | ToolQuestion)[] {
  const { bots, approvals, questions } = useApp();
  if (!enabled) return [];
  return [...approvals, ...questions].filter((x) => x.agentId !== botId && bots.some((b) => b.id === x.agentId)).sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
}

/** メインの Bot の会話の末尾に出す。会話には残らず、メインの Bot にも渡らない */
export function WaitingBots({ items }: { items: (ToolApproval | ToolQuestion)[] }) {
  const { bots } = useApp();
  return (
    // 質問すると答えはその Bot の会話に返るので、ここでは出さない
    <AskContext.Provider value={undefined}>
      {items.map((x) => {
        const bot = bots.find((b) => b.id === x.agentId)!;
        return (
          <section key={x.id} aria-label={`${bot.name} の確認待ち`}>
            <div className="flex items-center gap-1.5 text-[13px] text-zinc-600 dark:text-zinc-400">
              <Avatar agent={bot} className="size-5 text-[10px]" />
              <span className="min-w-0 truncate">
                <span className="font-medium">{"args" in x && x.source ? `${bot.name}（${x.source.name}）` : bot.name}</span> が{"args" in x ? "承認" : "答え"}を待っています
              </span>
              <button className="shrink-0 pl-2 text-xs text-blue-600 hover:underline dark:text-blue-400" onClick={() => navigate(`/b/${encodeURIComponent(bot.id)}`)}>
                会話を開く
              </button>
            </div>
            {"args" in x ? (
              <ToolCard call={{ callId: x.callId, name: x.tool, args: x.args, status: "running", pending: x }} />
            ) : (
              <div data-waiting={x.id} className="mt-2 w-fit max-w-full rounded-xl border border-amber-400 p-3 text-[13px] sm:max-w-[85%] dark:border-amber-600">
                <p className="mb-2 text-xs text-zinc-500">「{x.from}」からの質問</p>
                <QuestionCard question={x} />
              </div>
            )}
          </section>
        );
      })}
    </AskContext.Provider>
  );
}
