// 設定の各項目。Web の /settings/<項目> と同じ URL。中身は src/settings/ の、Web と同じ名前の部品
import { useLocalSearchParams } from "expo-router";
import type { SettingsTab } from "@karakuri/client";
import { SettingsScreen } from "../../src/settings/SettingsScreen";

export default function SettingsTabScreen() {
  const { tab } = useLocalSearchParams<{ tab: string }>();
  return <SettingsScreen tab={tab as SettingsTab} />;
}
