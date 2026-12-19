// 設定の「一般」。今はこの端末の分だけ（ほかの設定は段階 2 で足す）
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useApp } from "@karakuri/client/react";
import { useSession } from "../../src/session";
import { Button, Card, Muted } from "../../src/ui/parts";
import { useTheme } from "../../src/ui/theme";

export default function General() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { session, logout } = useSession();
  const { me } = useApp();

  const confirmLogout = () =>
    Alert.alert("ログアウトしますか", "この端末のトークンをサーバーから消します。もう一度使うときは、ログインし直してください。", [
      { text: "やめる", style: "cancel" },
      { text: "ログアウト", style: "destructive", onPress: () => void logout() },
    ]);

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <View style={[s.header, { paddingTop: insets.top + 6, borderColor: t.border }]}>
        <Pressable onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))} style={s.back} accessibilityLabel="戻る">
          <Text style={{ color: t.text, fontSize: 22 }}>‹</Text>
        </Pressable>
        <Text style={[s.title, { color: t.text }]}>設定</Text>
      </View>
      <ScrollView contentContainerStyle={[s.body, { paddingBottom: insets.bottom + 24 }]}>
        <Card>
          <Text style={[s.h, { color: t.text }]}>アカウント</Text>
          <Muted>サーバー：{session?.server}</Muted>
          <Muted>ログイン：{me?.email ?? me?.sub ?? "—"}</Muted>
          <Button variant="danger" title="ログアウト" onPress={confirmLogout} />
          {!session?.tokenId ? <Muted>貼り付けたトークンは、ログアウトしてもサーバーに残ります。Web の設定の一覧から消してください。</Muted> : null}
        </Card>
        <Card>
          <Text style={[s.h, { color: t.text }]}>この端末の通知</Text>
          <Muted>通知は、このあと足します（既定はオフ）。</Muted>
        </Card>
        <Muted style={{ textAlign: "center" }}>ほかの設定は、今は Web の画面で変えてください。</Muted>
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingBottom: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  back: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  title: { fontSize: 17, fontWeight: "600" },
  body: { padding: 16, gap: 14 },
  h: { fontSize: 16, fontWeight: "600" },
});
