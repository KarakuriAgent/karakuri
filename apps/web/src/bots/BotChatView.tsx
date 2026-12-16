import { useEffect, useState } from "react";
import { Brain, Clock, Pencil, RotateCcw } from "lucide-react";
import { api } from "../lib/api";
import { useApp } from "../lib/store";
import { closestLevel, thinkingLabel } from "../lib/thinking";
import { Conversation } from "../chat/Conversation";
import { AgentForm } from "../settings/AgentForm";
import { MemoryPanel } from "./MemoryPanel";
import { useBotChat } from "./useBotChat";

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

const iconButton = "rounded-lg p-2 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:hover:bg-zinc-800 dark:hover:text-zinc-200";

export function BotChatView({ botId, onOpenSidebar }: { botId: string; onOpenSidebar(): void }) {
  const { bots, models, groups, report } = useApp();
  const bot = bots.find((b) => b.id === botId)!;
  const model = models.find((m) => m.id === bot.modelId);
  const chat = useBotChat(botId);
  const [panel, setPanel] = useState<"edit" | "memory" | null>(null);
  const visible = useVisible();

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

  const tail = chat.pending.length > 0 && (
    <div className="space-y-2">
      {chat.pending.map((i) => (
        <div key={i.id} className="flex flex-col items-end gap-1">
          <div className="max-w-[85%] rounded-3xl bg-zinc-100 px-4 py-2.5 text-[15px] leading-7 whitespace-pre-wrap opacity-60 dark:bg-zinc-800">
            {i.author.type === "agent" && <div className="text-xs text-zinc-500">{i.author.name} から</div>}
            <div className="line-clamp-6 [overflow-wrap:anywhere]">{i.text}</div>
          </div>
          <span className="inline-flex items-center gap-1 pr-2 text-xs text-zinc-500">
            <Clock className="size-3" /> {i.status === "running" ? "準備中" : "待ち"}
          </span>
        </div>
      ))}
    </div>
  );

  return (
    <>
      <Conversation
        {...chat}
        onOpenSidebar={onOpenSidebar}
        title={
          <>
            <span className="truncate px-2.5 text-[15px] font-semibold">{bot.name}</span>
            <span className="hidden truncate text-xs text-zinc-400 sm:inline">
              {groups.find((g) => g.id === bot.groupId)?.name} · {model?.name ?? bot.modelId} · 思考 {thinkingLabel(model, closestLevel(model, bot.thinkingLevel))}
            </span>
          </>
        }
        actions={
          <>
            {chat.organizing && <span className="hidden animate-pulse text-xs text-zinc-400 sm:inline">記憶を整理しています…</span>}
            <button className={iconButton} onClick={() => setPanel("memory")} title="今やっていること（記憶）" aria-label="記憶">
              <Brain className="size-[18px]" />
            </button>
            <button className={iconButton} onClick={() => setPanel("edit")} title="Bot を編集" aria-label="Bot を編集">
              <Pencil className="size-[18px]" />
            </button>
            <button className={iconButton} onClick={() => void reset()} title="会話を最初からにする" aria-label="会話をリセット">
              <RotateCcw className="size-[18px]" />
            </button>
          </>
        }
        tail={tail}
        empty={
          <div className="mb-8 text-center">
            <h1 className="text-2xl font-semibold tracking-tight">{bot.name}</h1>
            {bot.description && <p className="mt-2 max-w-md text-sm text-zinc-500">{bot.description}</p>}
          </div>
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
      {panel === "memory" && <MemoryPanel bot={bot} onClose={() => setPanel(null)} />}
    </>
  );
}
