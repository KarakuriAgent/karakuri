import { useEffect } from "react";
import { ArrowLeft, BookOpen, Bot, CalendarClock, Boxes, Plug, SlidersHorizontal, Wrench } from "lucide-react";
import { backToChat, navigate, type SettingsTab } from "../lib/router";
import { useApp } from "../lib/store";
import { cx } from "../components/ui";
import { GeneralTab } from "./GeneralTab";
import { ProvidersTab } from "./ProvidersTab";
import { ModelsTab } from "./ModelsTab";
import { ToolsTab } from "./ToolsTab";
import { SkillsTab } from "./SkillsTab";
import { ScheduleList } from "../bots/SchedulesPanel";
import { AgentsTab } from "./AgentsTab";

const TABS: { id: SettingsTab; label: string; icon: typeof Bot; desc: string }[] = [
  { id: "general", label: "一般", icon: SlidersHorizontal, desc: "タイムゾーン・通知・アカウント" },
  { id: "providers", label: "プロバイダー", icon: Plug, desc: "LLM の接続先と API キー" },
  { id: "models", label: "モデル", icon: Boxes, desc: "利用するモデルの登録" },
  { id: "tools", label: "道具", icon: Wrench, desc: "Bot に使わせる道具の登録" },
  { id: "skills", label: "スキル", icon: BookOpen, desc: "Bot に持たせる手順書" },
  { id: "agents", label: "エージェント", icon: Bot, desc: "システムプロンプトやモデルの組み合わせ" },
  { id: "schedules", label: "予定", icon: CalendarClock, desc: "すべての Bot の、決めた時刻に動くもの。追加は、「予定」の道具をオンにした Bot の会話のメニューから" },
];

export function SettingsPage({ tab }: { tab: SettingsTab }) {
  const { toolProviders, reloadConfig, report } = useApp();
  // ログイン切れなど、画面の外で変わったものも出す
  useEffect(() => void reloadConfig().catch(report), [reloadConfig, report]);
  const loginNeeded = toolProviders.some((p) => p.enabled && p.login?.state === "required");
  const current = TABS.find((t) => t.id === tab)!;
  return (
    <div className="flex h-full flex-col md:flex-row">
      <aside className="shrink-0 border-b border-zinc-200 bg-zinc-50 md:w-60 md:border-r md:border-b-0 dark:border-zinc-800 dark:bg-zinc-900">
        <div className="p-3">
          <button
            className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-sm text-zinc-600 hover:bg-zinc-200/60 dark:text-zinc-400 dark:hover:bg-zinc-800"
            onClick={backToChat}
          >
            <ArrowLeft className="size-4" /> 会話に戻る
          </button>
        </div>
        <nav className="flex gap-1 overflow-x-auto px-3 pb-3 md:flex-col md:overflow-visible">
          {TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => navigate(`/settings/${t.id}`)}
              className={cx(
                "flex shrink-0 items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm",
                t.id === tab ? "bg-zinc-200/80 font-medium dark:bg-zinc-800" : "text-zinc-700 hover:bg-zinc-200/50 dark:text-zinc-300 dark:hover:bg-zinc-800/60",
              )}
            >
              <t.icon className="size-4" /> {t.label}
              {t.id === "tools" && loginNeeded && <span className="size-2 rounded-full bg-amber-500" role="img" aria-label="ログインが必要なものがあります" />}
            </button>
          ))}
        </nav>
      </aside>
      <main className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-4xl px-4 py-8 sm:px-8">
          <h1 className="text-xl font-semibold tracking-tight">{current.label}</h1>
          <p className="mt-1 mb-6 text-sm text-zinc-500">{current.desc}</p>
          {tab === "general" && <GeneralTab />}
          {tab === "providers" && <ProvidersTab />}
          {tab === "models" && <ModelsTab />}
          {tab === "tools" && <ToolsTab />}
          {tab === "skills" && <SkillsTab />}
          {tab === "agents" && <AgentsTab />}
          {tab === "schedules" && <ScheduleList />}
        </div>
      </main>
    </div>
  );
}
