import { useEffect, useState } from "react";
import { Brain, CalendarClock, Clock, Eye, Pencil, RotateCcw, SquareTerminal } from "lucide-react";
import { api } from "../lib/api";
import { useApp } from "../lib/store";
import { closestLevel, thinkingLabel } from "../lib/thinking";
import { Conversation } from "../chat/Conversation";
import { AgentForm } from "../settings/AgentForm";
import { JobsPanel, useJobs } from "./JobsPanel";
import { MemoryPanel } from "./MemoryPanel";
import { canSchedule, SchedulesPanel } from "./SchedulesPanel";
import { SubscriptionsPanel, WATCH_TOOL } from "./SubscriptionsPanel";
import { useBotChat } from "./useBotChat";
import { useWaitingBots, WaitingBots } from "./WaitingBots";

/** 画面が見えているか。裏にある間は既読にしない */
function useVisible() {
  const [visible, setVisible] = useState(document.visibilityState === "visible");
  useEffect(() => {
    const on = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  return visible;
}


export function BotChatView({ botId, onOpenSidebar }: { botId: string; onOpenSidebar(): void }) {
  const { bots, models, groups, settings, toolProviders, report } = useApp();
  const bot = bots.find((b) => b.id === botId)!;
  const model = models.find((m) => m.id === bot.modelId);
  const chat = useBotChat(botId);
  const [panel, setPanel] = useState<"edit" | "memory" | "jobs" | "watch" | "schedules" | null>(null);
  const visible = useVisible();
  const jobs = useJobs(bot, visible);
  const runningJobs = jobs.list.filter((j) => j.status === "running").length;

  // オフにしても、登録済みの予定があれば、止めたり消したりできるように残す
  const scheduling = canSchedule(bot);
  const [leftover, setLeftover] = useState(false);
  useEffect(() => {
    if (!scheduling && panel === null) api.schedules(botId).then((s) => setLeftover(s.length > 0), () => {});
  }, [scheduling, botId, panel]);

  const unread = bot.state.unread && visible && !chat.loading;
  useEffect(() => {
    if (unread) api.readBot(botId).catch(() => {}); // 失敗しても、次に開いたときに既読になる
  }, [unread, botId]);

  const reset = async () => {
    if (!confirm(`「${bot.name}」との会話を最初からにしますか？\n履歴と「今やっていること」の記憶が消えます。元に戻せません。`)) return;
    try {
      await api.resetBot(botId);
    } catch (e) {
      report(e);
    }
  };

  const others = useWaitingBots(botId, botId === settings.mainBotId);
  const other = others[0] && bots.find((b) => b.id === others[0]!.agentId);
  const tail = (chat.pending.length > 0 || others.length > 0) && (
    <div className="space-y-4">
      {chat.pending.map((i) => (
        <div key={i.id} className="flex flex-col items-end gap-1">
          <div className="max-w-[85%] rounded-3xl bg-(--accent) px-4 py-2 text-[15px] leading-7 whitespace-pre-wrap text-white opacity-60">
            {i.author.type !== "user" && <div className="text-xs opacity-80">{i.author.name} から</div>}
            <div className="line-clamp-6 [overflow-wrap:anywhere]">{i.text}</div>
          </div>
          <span className="inline-flex items-center gap-1 pr-2 text-xs text-zinc-500">
            <Clock className="size-3" /> {i.status === "running" ? "準備中" : "待ち"}
          </span>
        </div>
      ))}
      <WaitingBots items={others} />
    </div>
  );

  return (
    <>
      <Conversation
        {...chat}
        onOpenSidebar={onOpenSidebar}
        agent={bot}
        onAgent={() => setPanel("edit")}
        info={`${groups.find((g) => g.id === bot.groupId)?.name} · ${model?.name ?? bot.modelId} · 思考 ${thinkingLabel(model, closestLevel(model, bot.thinkingLevel))}`}
        note={chat.organizing ? "記憶を整理しています…" : undefined}
        status={runningJobs ? { label: `裏で ${runningJobs} 件の処理が進行中`, onClick: () => setPanel("jobs") } : undefined}
        menu={[
          { label: "今やっていること", icon: Brain, onClick: () => setPanel("memory") },
          ...(scheduling || leftover ? [{ label: "予定", icon: CalendarClock, onClick: () => setPanel("schedules") }] : []),
          ...(jobs.list.length ? [{ label: "裏の処理", icon: SquareTerminal, onClick: () => setPanel("jobs") }] : []),
          ...(toolProviders.some((p) => p.tools.some((t) => t.name === WATCH_TOOL)) ? [{ label: "変更の見張り", icon: Eye, onClick: () => setPanel("watch") }] : []),
          { label: "Bot を編集", icon: Pencil, onClick: () => setPanel("edit") },
          { label: "会話をリセット", icon: RotateCcw, danger: true, onClick: () => void reset() },
        ]}
        tail={tail}
        elsewhere={other && { id: others[0]!.id, label: `「${other.name}」が確認を待っています${others.length > 1 ? `（ほか ${others.length - 1} 件）` : ""}` }}
        empty={
          <p className="mb-8 max-w-md text-center text-sm text-zinc-500">{bot.description || "話しかけてみましょう"}</p>
        }
        composer={{
          onSend: (i) => void chat.send(i),
          onStop: () => void api.abortBot(botId).catch(report),
          restore: chat.rejected,
          sendWhileRunning: true,
          allowImages: !!model?.input.includes("image"),
          placeholder: `${bot.name} にメッセージを送信`,
        }}
      />
      {panel === "edit" && <AgentForm kind="bot" initial={bot} onClose={() => setPanel(null)} />}
      {panel === "jobs" && <JobsPanel bot={bot} jobs={jobs.list} reload={jobs.reload} onClose={() => setPanel(null)} />}
      {panel === "schedules" && <SchedulesPanel bot={bot} onClose={() => setPanel(null)} />}
      {panel === "watch" && <SubscriptionsPanel bot={bot} onClose={() => setPanel(null)} />}
      {panel === "memory" && <MemoryPanel bot={bot} onClose={() => setPanel(null)} />}
    </>
  );
}
