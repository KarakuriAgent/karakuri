import { useEffect } from "react";
import { ArrowLeft, BookOpen, Bot, Brain, CalendarClock, Boxes, Mic, Plug, Puzzle, SlidersHorizontal, Wrench } from "lucide-react";
import { backToChat, navigate, type SettingsTab } from "../lib/router";
import { useApp } from "../lib/store";
import { cx } from "../components/ui";
import { hasSettingsTab, SETTINGS_PAGE_ID } from "@karakuri/client";
import { PartsView } from "../components/PartsView";
import { PluginFrame } from "../components/PluginFrame";
import { GeneralTab } from "./GeneralTab";
import { ProvidersTab } from "./ProvidersTab";
import { ModelsTab } from "./ModelsTab";
import { VoiceTab } from "./VoiceTab";
import { ToolsTab } from "./ToolsTab";
import { SkillsTab } from "./SkillsTab";
import { ScheduleList } from "../bots/SchedulesPanel";
import { AgentsTab } from "./AgentsTab";
import { PluginsTab } from "./PluginsTab";
import { LongTermTab } from "./LongTermTab";

const TABS: { id: Exclude<SettingsTab, "plugin">; label: string; icon: typeof Bot; desc: string }[] = [
  { id: "general", label: "一般", icon: SlidersHorizontal, desc: "タイムゾーン・通知・アカウント" },
  { id: "providers", label: "プロバイダー", icon: Plug, desc: "LLM の接続先と API キー" },
  { id: "models", label: "モデル", icon: Boxes, desc: "利用するモデルの登録" },
  { id: "voice", label: "音声", icon: Mic, desc: "リアルタイム音声通話と speech.cpp の連携設定" },
  { id: "tools", label: "道具", icon: Wrench, desc: "Bot に使わせる道具の登録" },
  { id: "skills", label: "スキル", icon: BookOpen, desc: "Bot に持たせる手順書" },
  { id: "agents", label: "エージェント", icon: Bot, desc: "システムプロンプトやモデルの組み合わせ" },
  { id: "schedules", label: "予定", icon: CalendarClock, desc: "すべての Bot の、決めた時刻に動くもの。追加は、「予定」の道具をオンにした Bot の会話のメニューから" },
  { id: "memory", label: "長期記憶", icon: Brain, desc: "会話から覚えた事実の確認・修正・忘れさせること" },
  { id: "plugins", label: "プラグイン", icon: Puzzle, desc: "外部プラグインの状態・権限・ログの確認" },
];

export function SettingsPage({ tab, pluginId }: { tab: SettingsTab; pluginId?: string }) {
  const { toolProviders, plugins, voiceStatus, reloadConfig, report } = useApp();
  // ログイン切れなど、画面の外で変わったものも出す
  useEffect(() => void reloadConfig().catch(report), [reloadConfig, report]);
  const loginNeeded = toolProviders.some((p) => p.enabled && p.login?.state === "required");
  const pluginProblem = !!plugins.configError || plugins.plugins.some((p) => p.status === "failed" || p.status === "degraded");
  const voiceProblem = !!voiceStatus?.enabled && !voiceStatus.connected;
  const pluginTabs = plugins.plugins.filter(hasSettingsTab);
  const activePlugin = tab === "plugin" && pluginId ? pluginTabs.find((p) => p.id === pluginId) : undefined;
  const current = tab !== "plugin" ? TABS.find((t) => t.id === tab) : undefined;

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
              {t.id === "voice" && voiceProblem && <span className="size-2 rounded-full bg-amber-500" role="img" aria-label="speech.cpp に接続できません" />}
              {t.id === "tools" && loginNeeded && <span className="size-2 rounded-full bg-amber-500" role="img" aria-label="ログインが必要なものがあります" />}
              {t.id === "plugins" && pluginProblem && <span className="size-2 rounded-full bg-amber-500" role="img" aria-label="エラーのあるプラグインがあります" />}
            </button>
          ))}
          {pluginTabs.length > 0 && (
            <>
              <hr className="my-2 hidden border-zinc-200 md:block dark:border-zinc-800" />
              {pluginTabs.map((p) => (
                <button
                  key={p.id}
                  onClick={() => navigate(`/settings/plugin/${encodeURIComponent(p.id)}`)}
                  className={cx(
                    "flex shrink-0 items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm",
                    tab === "plugin" && pluginId === p.id
                      ? "bg-zinc-200/80 font-medium dark:bg-zinc-800"
                      : "text-zinc-700 hover:bg-zinc-200/50 dark:text-zinc-300 dark:hover:bg-zinc-800/60",
                  )}
                >
                  <Puzzle className="size-4" /> {p.ui!.settingsTab!.label}
                </button>
              ))}
            </>
          )}
        </nav>
      </aside>
      <main className="min-w-0 flex-1 overflow-y-auto">
        {tab === "plugin" ? (
          activePlugin ? (
            <div className="flex h-full flex-col">
              <div className="border-b border-zinc-200 px-4 py-4 sm:px-8 dark:border-zinc-800">
                <h1 className="text-xl font-semibold tracking-tight">{activePlugin.ui!.settingsTab!.label}</h1>
                <p className="mt-0.5 text-xs text-zinc-500">プラグイン：{activePlugin.name} (v{activePlugin.version})</p>
              </div>
              <div className="min-h-0 flex-1">
                {activePlugin.ui!.settingsTab!.kind === "parts" ? (
                  <PartsView key={activePlugin.id} pluginId={activePlugin.id} pageId={SETTINGS_PAGE_ID} />
                ) : (
                  <PluginFrame
                    pluginId={activePlugin.id}
                    entryPath={activePlugin.uiEntries!.settingsTab!}
                    title={activePlugin.ui!.settingsTab!.label}
                    placement="settings"
                  />
                )}
              </div>
            </div>
          ) : (
            <div className="mx-auto max-w-4xl px-4 py-8 sm:px-8">
              <p className="text-sm text-zinc-500">このプラグインの設定画面は見つかりません。</p>
            </div>
          )
        ) : (
          current && (
            <div className="mx-auto max-w-4xl px-4 py-8 sm:px-8">
              <h1 className="text-xl font-semibold tracking-tight">{current.label}</h1>
              <p className="mt-1 mb-6 text-sm text-zinc-500">{current.desc}</p>
              {tab === "general" && <GeneralTab />}
              {tab === "providers" && <ProvidersTab />}
              {tab === "models" && <ModelsTab />}
              {tab === "voice" && <VoiceTab />}
              {tab === "tools" && <ToolsTab />}
              {tab === "skills" && <SkillsTab />}
              {tab === "agents" && <AgentsTab />}
              {tab === "schedules" && <ScheduleList />}
              {tab === "memory" && <LongTermTab />}
              {tab === "plugins" && <PluginsTab />}
            </div>
          )
        )}
      </main>
    </div>
  );
}
