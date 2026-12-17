import { useEffect, useState } from "react";
import { Bot, Pencil, SquarePen } from "lucide-react";
import { api, type UserInput } from "../lib/api";
import { navigate, type Route } from "../lib/router";
import { useClearNotifications } from "../lib/push";
import { useApp } from "../lib/store";
import { closestLevel, thinkingLabel } from "../lib/thinking";
import { Button, cx } from "../components/ui";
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

  // スマホでは、会話の画面を右にずらして、後ろのメニューを見せる。
  // ずらしていないときは transform を付けない（中の fixed の基準が変わるため）
  return (
    <div className="flex h-full overflow-hidden bg-zinc-200 md:bg-transparent dark:bg-black md:dark:bg-transparent">
      <aside
        className={cx(
          "w-[82vw] max-w-80 shrink-0 max-md:fixed max-md:inset-y-0 max-md:left-0 max-md:transition-[visibility] max-md:duration-300 md:w-72",
          !sidebarOpen && "max-md:invisible",
        )}
      >
        {sidebar}
      </aside>
      <main
        className={cx(
          "relative flex min-w-0 flex-1 flex-col bg-white transition-[translate,border-radius] duration-300 ease-out dark:bg-[#191919]",
          sidebarOpen && "overflow-hidden max-md:translate-x-[min(82vw,20rem)] max-md:rounded-l-[2.5rem] max-md:shadow-2xl",
        )}
      >
        {route.name === "chat" && <ChatView key={route.sessionId ?? "new"} sessionId={route.sessionId} onOpenSidebar={open} />}
        {botId && !lost && <BotChatView key={botId} botId={botId} onOpenSidebar={open} />}
        {route.name === "home" && !main && <MainBotSetup onOpenSidebar={open} />}
        {sidebarOpen && <button className="absolute inset-0 z-30 bg-white/40 md:hidden dark:bg-black/40" onClick={() => setSidebarOpen(false)} aria-label="メニューを閉じる" />}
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
  useClearNotifications(sessionId && `/c/${encodeURIComponent(sessionId)}`);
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
      agent={agent}
      onAgent={() => navigate("/settings/agents")}
      info={model && agent ? `${model.name ?? model.modelId} · 思考 ${thinkingLabel(model, closestLevel(model, agent.thinkingLevel))}` : undefined}
      menu={[
        { label: "新しいチャット", icon: SquarePen, onClick: () => navigate("/new") },
        { label: "エージェントの設定", icon: Pencil, onClick: () => navigate("/settings/agents") },
      ]}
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
