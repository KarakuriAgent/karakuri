// 画面の URL の決まり。Web とアプリで同じにする（通知の path をそのまま開くため）

export type Route =
  /** メインの Bot へ（なければ設定を促す） */
  | { name: "home" }
  | { name: "chat"; sessionId?: string }
  | { name: "bot"; botId: string }
  | { name: "plugin"; pluginId: string; pageId: string }
  | { name: "settings"; tab: SettingsTab; pluginId?: string };

export type SettingsTab = "general" | "providers" | "models" | "voice" | "tools" | "skills" | "agents" | "schedules" | "memory" | "plugins" | "plugin";
const TABS: SettingsTab[] = ["general", "providers", "models", "voice", "tools", "skills", "agents", "schedules", "memory", "plugins"];

export function parseRoute(path: string): Route {
  const parts = path.split("/").filter(Boolean).map(decodeURIComponent);
  if (parts[0] === "settings") {
    if (parts[1] === "plugin" && parts[2]) return { name: "settings", tab: "plugin", pluginId: parts[2] };
    const tab = TABS.includes(parts[1] as SettingsTab) ? (parts[1] as SettingsTab) : "general";
    return { name: "settings", tab };
  }
  if (parts[0] === "p" && parts[1] && parts[2]) return { name: "plugin", pluginId: parts[1], pageId: parts[2] };
  if (parts[0] === "c" && parts[1]) return { name: "chat", sessionId: parts[1] };
  if (parts[0] === "b" && parts[1]) return { name: "bot", botId: parts[1] };
  return parts[0] === "new" ? { name: "chat" } : { name: "home" };
}
