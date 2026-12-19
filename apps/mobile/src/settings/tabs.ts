// 設定の項目。Web の settings/SettingsPage.tsx の TABS と同じ並び・同じ言葉
import { BookOpen, Bot, Boxes, Brain, CalendarClock, Mic, Plug, Puzzle, SlidersHorizontal, Wrench } from "lucide-react-native";
import type { SettingsTab } from "@karakuri/client";
import type { IconType } from "../ui/kit";

export type Tab = Exclude<SettingsTab, "plugin">;

export const TABS: { id: Tab; label: string; icon: IconType; desc: string }[] = [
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
