import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { useApp } from "@karakuri/client/react";
import { BotScreen } from "../src/screens/BotScreen";
import { Button, Muted } from "../src/ui/parts";
import { useTheme } from "../src/ui/theme";
import { useMenu } from "../src/menu/SideMenu";

/** 開いた直後は、メインの Bot の会話 */
export default function Home() {
  const t = useTheme();
  const menu = useMenu();
  const { loaded, settings, bots } = useApp();
  // クイック設定のタイルは ?compose=<時刻> で開き、すぐ書けるようにする
  const { compose } = useLocalSearchParams<{ compose?: string }>();
  if (!loaded) return <ActivityIndicator style={{ flex: 1 }} />;
  const main = bots.find((b) => b.id === settings.mainBotId);
  if (main) return <BotScreen botId={main.id} focusKey={compose} />;
  return (
    <View style={s.root}>
      <Text style={{ color: t.text, fontSize: 18, fontWeight: "600" }}>メインの Bot がまだありません</Text>
      <Muted style={{ textAlign: "center" }}>設定の「エージェント」で Bot を作り、メインに選んでください。</Muted>
      <Button title="メニューを開く" onPress={menu.open} />
    </View>
  );
}

const s = StyleSheet.create({ root: { flex: 1, alignItems: "center", justifyContent: "center", gap: 14, padding: 24 } });
