// 設定の中で、ほかの項目を開く。設定の画面の中なら画面を積まずに入れ替え、外からなら設定を開く
import { createContext, useContext } from "react";
import { router } from "expo-router";
import type { SettingsTab } from "@karakuri/client";
import { TABS, type Tab } from "./tabs";

export type Where = { tab: SettingsTab; pluginId?: string };

/** "/settings/tools" や "/settings/plugin/x" を、設定の中の場所にする */
function parse(path: string): Where | undefined {
  const m = /^\/settings(?:\/([^/?#]+))?(?:\/([^/?#]+))?/.exec(path);
  if (!m) return undefined;
  if (m[1] === "plugin" && m[2]) return { tab: "plugin", pluginId: decodeURIComponent(m[2]) };
  const tab = (m[1] ?? "general") as Tab;
  return TABS.some((x) => x.id === tab) ? { tab } : undefined;
}

export const SettingsNav = createContext<((w: Where) => void) | null>(null);

/** 設定の項目を開く。設定の画面の中なら、画面を積まずにその場で入れ替える（Web の navigate と同じ見え方） */
export function useOpenSettings() {
  const go = useContext(SettingsNav);
  return (path: string) => {
    const w = parse(path);
    if (go && w) go(w);
    else router.push(path as never);
  };
}

