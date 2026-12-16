import { useState } from "react";
import { Bot, Menu } from "lucide-react";
import { Avatar } from "../components/Avatar";
import { api, MAIN_GROUP_ID } from "../lib/api";
import { navigate } from "../lib/router";
import { useApp } from "../lib/store";
import { Button } from "../components/ui";
import { AgentForm } from "../settings/AgentForm";

/** メインの Bot がまだないときの、最初の画面 */
export function MainBotSetup({ onOpenSidebar }: { onOpenSidebar(): void }) {
  const { bots, models, reloadConfig, report } = useApp();
  const [creating, setCreating] = useState(false);
  const candidates = bots.filter((b) => b.groupId === MAIN_GROUP_ID);

  const choose = async (id: string) => {
    try {
      await api.updateSettings({ mainBotId: id });
      await reloadConfig(); // メインの会話に移る
    } catch (e) {
      report(e);
    }
  };

  return (
    <>
      <header className="flex h-14 shrink-0 items-center px-3 md:hidden">
        <button className="rounded-lg p-2 text-zinc-500" onClick={onOpenSidebar} aria-label="サイドバーを開く">
          <Menu className="size-5" />
        </button>
      </header>
      <div className="flex flex-1 flex-col items-center justify-center overflow-y-auto px-4 pb-24 text-center">
        <Bot className="mb-4 size-11 text-zinc-300 dark:text-zinc-600" />
        <h1 className="text-2xl font-semibold tracking-tight">メインの Bot を{candidates.length ? "選びましょう" : "作りましょう"}</h1>
        <p className="mt-2 max-w-md text-sm leading-6 text-zinc-500">
          開いた直後に表示される、いつもの話し相手です。会話は 1 本でずっと続き、今やっていることを覚えています。
        </p>
        {models.length === 0 ? (
          <>
            <p className="mt-6 text-sm">先に、使うモデルを登録してください。</p>
            <Button className="mt-3" variant="primary" onClick={() => navigate("/settings/providers")}>
              プロバイダーの設定を開く
            </Button>
          </>
        ) : (
          <>
            {candidates.length > 0 && (
              <div className="mt-6 w-full max-w-sm space-y-2">
                {candidates.map((b) => (
                  <button
                    key={b.id}
                    className="flex w-full items-center gap-3 rounded-xl border border-zinc-200 px-4 py-3 text-left hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-900"
                    onClick={() => void choose(b.id)}
                  >
                    <Avatar agent={b} className="size-9" />
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">{b.name}</span>
                      {b.description && <span className="block truncate text-xs text-zinc-500">{b.description}</span>}
                    </span>
                  </button>
                ))}
              </div>
            )}
            <Button className="mt-6" variant={candidates.length ? "secondary" : "primary"} onClick={() => setCreating(true)}>
              {candidates.length ? "新しく作る" : "メインの Bot を作る"}
            </Button>
          </>
        )}
        <Button className="mt-2" variant="ghost" onClick={() => navigate("/new")}>
          あとで
        </Button>
      </div>
      {creating && <AgentForm kind="bot" asMain onClose={() => setCreating(false)} />}
    </>
  );
}
