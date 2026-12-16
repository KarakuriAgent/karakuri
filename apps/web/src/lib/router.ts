import { useEffect, useState } from "react";

export type Route =
  /** メインの Bot へ（なければ設定を促す） */
  | { name: "home" }
  | { name: "chat"; sessionId?: string }
  | { name: "bot"; botId: string }
  | { name: "settings"; tab: SettingsTab };

export type SettingsTab = "general" | "providers" | "models" | "tools" | "skills" | "agents" | "schedules";
const TABS: SettingsTab[] = ["general", "providers", "models", "tools", "skills", "agents", "schedules"];

export function parseRoute(path: string): Route {
  const parts = path.split("/").filter(Boolean).map(decodeURIComponent);
  if (parts[0] === "settings") {
    const tab = TABS.includes(parts[1] as SettingsTab) ? (parts[1] as SettingsTab) : "general";
    return { name: "settings", tab };
  }
  if (parts[0] === "c" && parts[1]) return { name: "chat", sessionId: parts[1] };
  if (parts[0] === "b" && parts[1]) return { name: "bot", botId: parts[1] };
  return parts[0] === "new" ? { name: "chat" } : { name: "home" };
}

let lastPlace = "/";
/** 設定から戻る先。最後に見ていた会話 */
export const backToChat = () => navigate(lastPlace);
const remember = () => {
  if (parseRoute(location.pathname).name !== "settings") lastPlace = location.pathname;
};

const EVENT = "karakuri:navigate";

export function navigate(path: string, opts: { replace?: boolean } = {}) {
  if (opts.replace) history.replaceState(null, "", path);
  else history.pushState(null, "", path);
  window.dispatchEvent(new Event(EVENT));
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(location.pathname));
  useEffect(() => {
    remember();
    const on = () => {
      remember();
      setRoute(parseRoute(location.pathname));
    };
    window.addEventListener("popstate", on);
    window.addEventListener(EVENT, on);
    return () => {
      window.removeEventListener("popstate", on);
      window.removeEventListener(EVENT, on);
    };
  }, []);
  return route;
}
