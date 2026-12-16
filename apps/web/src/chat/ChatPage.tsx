import { useEffect, useState } from "react";
import { Bot, SquarePen } from "lucide-react";
import { api, type UserInput } from "../lib/api";
import { navigate, type Route } from "../lib/router";
import { useApp } from "../lib/store";
import { closestLevel, thinkingLabel } from "../lib/thinking";
import { Button } from "../components/ui";
import { BotChatView } from "../bots/BotChatView";
import { MainBotSetup } from "../bots/MainBotSetup";
import { Conversation } from "./Conversation";
import { Sidebar } from "./Sidebar";
import { pendingSends, useChat } from "./useChat";

export function ChatPage({ route }: { route: Exclude<Route, { name: "settings" }> }) {
  const { settings, bots } = useApp();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const botId = route.name === "bot" ? route.botId : undefined;
  // 左に開いているグループ。最初だけ今の Bot に合わせ、その後はユーザーが選んだときだけ変える
  const [groupId, setGroupId] = useState(() => (botId && botId !== settings.mainBotId ? bots.find((b) => b.id === botId)?.groupId : undefined));

  const main = settings.mainBotId;
  const lost = !!botId && !bots.some((b) => b.id === botId);
  useEffect(() => {
    if (route.name === "home" && main) navigate(`/b/${encodeURIComponent(main)}`, { replace: true });
    else if (lost) navigate("/", { replace: true }); // 削除された Bot
  }, [route.name, main, lost]);

  useEffect(() => setSidebarOpen(false), [route]); // 別の会話に移ったら引き出しを閉じる

  const open = () => setSidebarOpen(true);
  const sidebar = (
    <Sidebar
      sessionId={route.name === "chat" ? route.sessionId : undefined}
      botId={botId}
      groupId={groupId}
      onGroup={setGroupId}
      onClose={() => setSidebarOpen(false)}
    />
  );

  return (
    <div className="flex h-full">
      <aside className="hidden border-r border-zinc-200 md:block dark:border-zinc-800">{sidebar}</aside>
      {sidebarOpen && (
        <div className="fixed inset-0 z-30 md:hidden">
          <div className="absolute inset-0 bg-black/40" onClick={() => setSidebarOpen(false)} />
          <div className="absolute inset-y-0 left-0 shadow-xl">{sidebar}</div>
        </div>
      )}
      <main className="flex min-w-0 flex-1 flex-col">
        {route.name === "chat" && <ChatView key={route.sessionId ?? "new"} sessionId={route.sessionId} onOpenSidebar={open} />}
        {botId && !lost && <BotChatView key={botId} botId={botId} onOpenSidebar={open} />}
        {route.name === "home" && !main && <MainBotSetup onOpenSidebar={open} />}
      </main>
    </div>
  );
}

function ChatView({ sessionId, onOpenSidebar }: { sessionId?: string; onOpenSidebar(): void }) {
  const { agents, models, settings, sessions, loaded, reloadSessions, report } = useApp();
  // チャットの相手は、チャット用エージェント 1 体で固定
  const agent = agents.find((a) => a.id === settings.defaultAgentId);
  const model = models.find((m) => m.id === agent?.modelId);
  const chat = useChat(sessionId, () => void reloadSessions());
  const [unsent, setUnsent] = useState<UserInput | null>(null);

  const lost = !!sessionId && loaded && !sessions.some((s) => s.id === sessionId);
  useEffect(() => {
    if (lost) navigate("/new", { replace: true });
  }, [lost]);

  const send = async (input: UserInput) => {
    if (sessionId) return chat.send(input);
    if (!agent) return;
    setUnsent(null);
    try {
      const s = await api.createSession();
      pendingSends.set(s.id, input);
      await reloadSessions();
      navigate(`/c/${s.id}`);
    } catch (e) {
      setUnsent(input);
      report(e);
    }
  };

  return (
    <Conversation
      {...chat}
      onOpenSidebar={onOpenSidebar}
      title={
        <>
          {agent && (
            <button className="truncate rounded-lg px-2.5 py-1.5 text-[15px] font-semibold hover:bg-zinc-100 dark:hover:bg-zinc-800" onClick={() => navigate("/settings/agents")} title="エージェントの設定">
              {agent.name}
            </button>
          )}
          {model && <span className="hidden truncate text-xs text-zinc-400 sm:inline">{model.name ?? model.modelId} · 思考 {thinkingLabel(model, closestLevel(model, agent!.thinkingLevel))}</span>}
        </>
      }
      actions={
        <button className="rounded-lg p-2 text-zinc-500 hover:bg-zinc-100 md:hidden dark:hover:bg-zinc-800" onClick={() => navigate("/new")} aria-label="新しいチャット">
          <SquarePen className="size-5" />
        </button>
      }
      noComposer={!agent}
      empty={
        agent ? (
          <h1 className="mb-8 text-2xl font-semibold tracking-tight sm:text-3xl">何をお手伝いしましょう？</h1>
        ) : (
          <div className="max-w-sm text-center">
            <Bot className="mx-auto mb-3 size-10 text-zinc-300" />
            <p className="font-medium">チャット用のエージェントがまだありません</p>
            <p className="mt-1 text-sm text-zinc-500">設定でプロバイダーとモデルを登録し、エージェントを作成してください。</p>
            <Button className="mt-4" variant="primary" onClick={() => navigate("/settings/providers")}>
              設定を開く
            </Button>
          </div>
        )
      }
      composer={{
        onSend: (i) => void send(i),
        onStop: () => void chat.abort().catch(report),
        restore: unsent ?? chat.rejected,
        disabled: !agent,
        allowImages: !!model?.input.includes("image"),
        placeholder: agent ? `${agent.name} にメッセージを送信` : undefined,
      }}
    />
  );
}
