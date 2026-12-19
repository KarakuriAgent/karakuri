// Web の bots/MainBotSetup.tsx を移したもの
import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, useColorScheme, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Bot, Menu } from "lucide-react-native";
import { MAIN_GROUP_ID } from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { Avatar } from "../ui/Avatar";
import { Button } from "../ui/kit";
import { useTheme } from "../ui/theme";
import { useMenu } from "../menu/SideMenu";
import { AgentForm } from "../settings/AgentForm";

/** メインの Bot がまだないときの、最初の画面 */
export function MainBotSetup() {
  const { api } = useClient();
  const { bots, models, reloadConfig, report } = useApp();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const menu = useMenu();
  const dark = useColorScheme() === "dark";
  const [creating, setCreating] = useState(false);
  const candidates = bots.filter((b) => b.groupId === MAIN_GROUP_ID);

  const choose = async (id: string) => {
    try {
      await api.updateSettings({ mainBotId: id });
      await reloadConfig(); // メインの会話に移る
    } catch (e) {
      report(e);
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <View style={[s.header, { marginTop: insets.top }]}>
        <Pressable onPress={menu.open} style={({ pressed }) => [s.menuButton, pressed && { backgroundColor: t.hover }]} accessibilityLabel="サイドバーを開く">
          <Menu size={20} color={t.muted} />
        </Pressable>
      </View>
      <ScrollView contentContainerStyle={[s.body, { paddingBottom: insets.bottom + 96 }]}>
        {/* text-zinc-300 dark:text-zinc-600 */}
        <Bot size={44} color={dark ? "#52525b" : "#d4d4d8"} style={{ marginBottom: 16 }} />
        <Text style={[s.title, { color: t.text }]}>メインの Bot を{candidates.length ? "選びましょう" : "作りましょう"}</Text>
        <Text style={s.lead}>開いた直後に表示される、いつもの話し相手です。会話は 1 本でずっと続き、今やっていることを覚えています。</Text>
        {models.length === 0 ? (
          <>
            <Text style={{ marginTop: 24, fontSize: 14, lineHeight: 20, color: t.text, textAlign: "center" }}>先に、使うモデルを登録してください。</Text>
            <Button style={{ marginTop: 12, alignSelf: "center" }} variant="primary" onPress={() => router.push("/settings/providers" as never)}>
              プロバイダーの設定を開く
            </Button>
          </>
        ) : (
          <>
            {candidates.length > 0 && (
              <View style={{ marginTop: 24, width: "100%", maxWidth: 384, gap: 8 }}>
                {candidates.map((b) => (
                  <Pressable
                    key={b.id}
                    onPress={() => void choose(b.id)}
                    style={({ pressed }) => [s.candidate, { borderColor: dark ? "#27272a" : "#e4e4e7", backgroundColor: pressed ? (dark ? "#18181b" : "#fafafa") : "transparent" }]}
                  >
                    <Avatar agent={b} size={36} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text numberOfLines={1} style={{ fontSize: 14, lineHeight: 20, fontWeight: "500", color: t.text }}>
                        {b.name}
                      </Text>
                      {b.description ? (
                        <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 16, color: "#71717a" }}>
                          {b.description}
                        </Text>
                      ) : null}
                    </View>
                  </Pressable>
                ))}
              </View>
            )}
            <Button style={{ marginTop: 24, alignSelf: "center" }} variant={candidates.length ? "secondary" : "primary"} onPress={() => setCreating(true)}>
              {candidates.length ? "新しく作る" : "メインの Bot を作る"}
            </Button>
          </>
        )}
        <Button style={{ marginTop: 8, alignSelf: "center" }} variant="ghost" onPress={() => router.replace("/new")}>
          あとで
        </Button>
      </ScrollView>
      {creating && <AgentForm kind="bot" asMain onClose={() => setCreating(false)} />}
    </View>
  );
}

const s = StyleSheet.create({
  // h-14 px-3。ボタンは rounded-lg p-2
  header: { height: 56, flexDirection: "row", alignItems: "center", paddingHorizontal: 12 },
  menuButton: { padding: 8, borderRadius: 8 },
  // flex-1 items-center justify-center px-4 pb-24 text-center
  body: { flexGrow: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 16 },
  title: { fontSize: 24, lineHeight: 32, fontWeight: "600", letterSpacing: -0.6, textAlign: "center" },
  lead: { marginTop: 8, maxWidth: 448, fontSize: 14, lineHeight: 24, color: "#71717a", textAlign: "center" },
  candidate: { flexDirection: "row", alignItems: "center", gap: 12, borderWidth: 1, borderRadius: 12, paddingHorizontal: 16, paddingVertical: 12 },
});
