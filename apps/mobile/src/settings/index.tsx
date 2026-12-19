// 設定の各画面の中身。まだアプリに移していないものは入れない（[tab].tsx が「まだ」と出す）
import type { ComponentType } from "react";
import type { Tab } from "./tabs";
import { ScheduleList } from "../bots/SchedulesPanel";
import { AgentsTab } from "./AgentsTab";
import { GeneralTab } from "./GeneralTab";
import { LongTermTab } from "./LongTermTab";
import { ModelsTab } from "./ModelsTab";
import { PluginsTab } from "./PluginsTab";
import { ProvidersTab } from "./ProvidersTab";
import { SkillsTab } from "./SkillsTab";
import { ToolsTab } from "./ToolsTab";
import { VoiceTab } from "./VoiceTab";

export const TAB_VIEWS: Partial<Record<Tab, ComponentType>> = {
  general: GeneralTab,
  providers: ProvidersTab,
  models: ModelsTab,
  voice: VoiceTab,
  tools: ToolsTab,
  skills: SkillsTab,
  agents: AgentsTab,
  schedules: () => <ScheduleList />,
  memory: LongTermTab,
  plugins: PluginsTab,
};
