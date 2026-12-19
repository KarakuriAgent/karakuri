// プラグインの設定タブ（設定の一覧の下の段）。Web の /settings/plugin/<プラグイン> と同じ URL。部品で作るタブはアプリの部品で、HTML は WebView で出す
import { useLocalSearchParams } from "expo-router";
import { SETTINGS_PAGE_ID } from "@karakuri/client";
import { useApp } from "@karakuri/client/react";
import { PartsView } from "../../../src/plugins/PartsView";
import { PluginFrame } from "../../../src/plugins/PluginFrame";
import { Page } from "../../../src/settings/Page";
import { Hint } from "../../../src/ui/kit";

export default function PluginSettings() {
  const { pluginId } = useLocalSearchParams<{ pluginId: string }>();
  const { plugins } = useApp();
  const p = plugins.plugins.find((x) => x.id === pluginId);
  const tab = p?.ui?.settingsTab;
  const entry = p?.uiEntries?.settingsTab;
  if (p && tab?.kind === "parts")
    return (
      <Page title={tab.label} scroll={false}>
        <PartsView key={p.id} pluginId={p.id} pageId={SETTINGS_PAGE_ID} />
      </Page>
    );
  if (!p || !tab || !entry)
    return (
      <Page title="設定">
        <Hint>このプラグインの設定画面は見つかりません。</Hint>
      </Page>
    );
  return (
    <Page title={tab.label} scroll={false}>
      <PluginFrame pluginId={p.id} entryPath={entry} title={tab.label} placement="settings" />
    </Page>
  );
}
