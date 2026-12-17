import { Loader2 } from "lucide-react";
import { useRoute } from "./lib/router";
import { useApp } from "./lib/store";
import { ChatPage } from "./chat/ChatPage";
import { SettingsPage } from "./settings/SettingsPage";

export function App() {
  const route = useRoute();
  const { loaded } = useApp();
  if (!loaded) {
    return (
      <div className="flex h-full items-center justify-center text-zinc-400">
        <Loader2 className="size-6 animate-spin" />
      </div>
    );
  }
  return route.name === "settings" ? <SettingsPage tab={route.tab} pluginId={route.pluginId} /> : <ChatPage route={route} />;
}
