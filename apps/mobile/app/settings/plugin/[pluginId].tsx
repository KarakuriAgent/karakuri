// プラグインの設定タブ（設定の並びの後ろ）。Web の /settings/plugin/<プラグイン> と同じ URL。部品で作るタブはアプリの部品で、HTML は WebView で出す
import { useLocalSearchParams } from "expo-router";
import { SettingsScreen } from "../../../src/settings/SettingsScreen";

export default function PluginSettings() {
  const { pluginId } = useLocalSearchParams<{ pluginId: string }>();
  return <SettingsScreen tab="plugin" pluginId={pluginId} />;
}
