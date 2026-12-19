import { ActivityIndicator } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { useApp } from "@karakuri/client/react";
import { BotScreen } from "../src/screens/BotScreen";
import { MainBotSetup } from "../src/bots/MainBotSetup";

/** 開いた直後は、メインの Bot の会話。まだなければ、メインの Bot を選ぶか作る */
export default function Home() {
  const { loaded, settings, bots } = useApp();
  // クイック設定のタイルは ?compose=<時刻> で開き、すぐ書けるようにする
  const { compose } = useLocalSearchParams<{ compose?: string }>();
  if (!loaded) return <ActivityIndicator style={{ flex: 1 }} />;
  const main = bots.find((b) => b.id === settings.mainBotId);
  if (main) return <BotScreen botId={main.id} focusKey={compose} />;
  return <MainBotSetup />;
}
