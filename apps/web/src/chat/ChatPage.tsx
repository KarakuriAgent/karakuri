import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowDown, Bot, ChevronDown, PanelLeft, SquarePen, X } from "lucide-react";
import { api, type UserInput } from "../lib/api";
import { navigate } from "../lib/router";
import { useApp } from "../lib/store";
import { Button } from "../components/ui";
import { Sidebar } from "./Sidebar";
import { Composer } from "./Composer";
import { DraftView, MessageView } from "./Messages";
import { pendingSends, useChat } from "./useChat";

export function ChatPage({ sessionId }: { sessionId?: string }) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  return (
    <div className="flex h-full">
      <aside className="hidden border-r border-zinc-200 md:block dark:border-zinc-800">
        <Sidebar activeId={sessionId} onClose={() => {}} />
      </aside>
      {sidebarOpen && (
        <div className="fixed inset-0 z-30 md:hidden">
          <div className="absolute inset-0 bg-black/40" onClick={() => setSidebarOpen(false)} />
          <div className="absolute inset-y-0 left-0 shadow-xl">
            <Sidebar activeId={sessionId} onClose={() => setSidebarOpen(false)} />
          </div>
        </div>
      )}
      <main className="flex min-w-0 flex-1 flex-col">
        <ChatView key={sessionId ?? "new"} sessionId={sessionId} onOpenSidebar={() => setSidebarOpen(true)} />
      </main>
    </div>
  );
}

function ChatView({ sessionId, onOpenSidebar }: { sessionId?: string; onOpenSidebar(): void }) {
  const { agents, models, settings, sessions, loaded, reloadSessions, report } = useApp();
  const session = sessions.find((s) => s.id === sessionId);
  const [newAgentId, setNewAgentId] = useState<string>();
  const agentId = session?.agentId ?? newAgentId ?? settings.defaultAgentId ?? agents[0]?.id;
  const agent = agents.find((a) => a.id === agentId);
  const model = models.find((m) => m.id === agent?.modelId);

  const chat = useChat(sessionId, () => void reloadSessions());
  const scroller = useRef<HTMLDivElement>(null);
  const [atBottom, setAtBottom] = useState(true);

  // 末尾に居るときだけ追従スクロール
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && atBottom) el.scrollTop = el.scrollHeight;
  }, [chat.messages, chat.draft, chat.tools, atBottom]);

  useEffect(() => {
    if (sessionId && loaded && sessions.length && !session) navigate("/", { replace: true });
  }, [sessionId, loaded, sessions.length, session]);

  const visible = useMemo(() => chat.messages, [chat.messages]);
  const empty = !sessionId || (!chat.loading && visible.length === 0 && !chat.running);

  const changeAgent = async (id: string) => {
    if (!sessionId) return setNewAgentId(id);
    try {
      await api.updateSession(sessionId, { agentId: id });
      await reloadSessions();
    } catch (e) {
      report(e);
    }
  };

  const send = async (input: UserInput) => {
    if (sessionId) return chat.send(input);
    if (!agentId) return report(new Error("エージェントがありません。設定から作成してください"));
    try {
      const s = await api.createSession({ agentId });
      pendingSends.set(s.id, input);
      await reloadSessions();
      navigate(`/c/${s.id}`, { replace: false });
    } catch (e) {
      report(e);
    }
  };

  const noAgents = loaded && agents.length === 0;

  return (
    <>
      <header className="flex h-14 shrink-0 items-center gap-2 px-3">
        <button className="rounded-lg p-2 text-zinc-500 hover:bg-zinc-100 md:hidden dark:hover:bg-zinc-800" onClick={onOpenSidebar} aria-label="サイドバーを開く">
          <PanelLeft className="size-5" />
        </button>
        {agents.length > 0 && (
          <div className="relative">
            <select
              value={agentId ?? ""}
              onChange={(e) => void changeAgent(e.target.value)}
              disabled={chat.running}
              className="appearance-none rounded-lg bg-transparent py-1.5 pr-7 pl-2.5 text-[15px] font-semibold outline-none hover:bg-zinc-100 dark:hover:bg-zinc-800"
            >
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
            <ChevronDown className="pointer-events-none absolute top-1/2 right-2 size-4 -translate-y-1/2 text-zinc-400" />
          </div>
        )}
        {model && <span className="hidden truncate text-xs text-zinc-400 sm:inline">{model.name ?? model.modelId}</span>}
        <div className="flex-1" />
        <button className="rounded-lg p-2 text-zinc-500 hover:bg-zinc-100 md:hidden dark:hover:bg-zinc-800" onClick={() => navigate("/")} aria-label="新しいチャット">
          <SquarePen className="size-5" />
        </button>
      </header>

      <div
        ref={scroller}
        className="relative flex-1 overflow-y-auto"
        onScroll={(e) => {
          const el = e.currentTarget;
          setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 80);
        }}
      >
        {empty ? (
          <div className="flex h-full flex-col items-center justify-center px-4 pb-24">
            {noAgents ? (
              <div className="max-w-sm text-center">
                <Bot className="mx-auto mb-3 size-10 text-zinc-300" />
                <p className="font-medium">エージェントがまだありません</p>
                <p className="mt-1 text-sm text-zinc-500">設定でプロバイダーとモデルを登録し、エージェントを作成してください。</p>
                <Button className="mt-4" variant="primary" onClick={() => navigate("/settings/providers")}>
                  設定を開く
                </Button>
              </div>
            ) : (
              <>
                <h1 className="mb-8 text-2xl font-semibold tracking-tight sm:text-3xl">何をお手伝いしましょう？</h1>
                <div className="w-full max-w-3xl">
                  <Composer
                    onSend={send}
                    onStop={() => {}}
                    running={false}
                    disabled={!agent}
                    allowImages={!!model?.input.includes("image")}
                    placeholder={agent ? `${agent.name} にメッセージを送信` : undefined}
                    autoFocus
                  />
                </div>
              </>
            )}
          </div>
        ) : (
          <div className="mx-auto w-full max-w-3xl space-y-8 px-4 pt-4 pb-10">
            {visible.map((m) => (
              <MessageView key={m.id} m={m} />
            ))}
            {chat.running && <DraftView draft={chat.draft} tools={chat.tools} />}
          </div>
        )}
      </div>

      {!empty && (
        <div className="relative shrink-0 px-4 pb-4">
          {!atBottom && (
            <button
              className="absolute -top-12 left-1/2 -translate-x-1/2 rounded-full border border-zinc-200 bg-white p-2 shadow-md dark:border-zinc-700 dark:bg-zinc-900"
              onClick={() => {
                setAtBottom(true);
                scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" });
              }}
              aria-label="最新へ"
            >
              <ArrowDown className="size-4" />
            </button>
          )}
          <div className="mx-auto w-full max-w-3xl">
            {chat.error && (
              <div className="mb-2 flex items-start gap-2 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950/50 dark:text-red-300">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                <span className="flex-1">{chat.error}</span>
                <button onClick={chat.clearError} aria-label="閉じる">
                  <X className="size-4" />
                </button>
              </div>
            )}
            <Composer
              onSend={send}
              onStop={() => void chat.abort().catch(report)}
              running={chat.running}
              disabled={!agent}
              allowImages={!!model?.input.includes("image")}
              placeholder={agent ? `${agent.name} にメッセージを送信` : undefined}
              autoFocus
            />
            <p className="mt-2 text-center text-xs text-zinc-400">Enter で送信 · Shift+Enter で改行</p>
          </div>
        </div>
      )}
    </>
  );
}
