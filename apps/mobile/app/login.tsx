// サーバーの URL を入れてログインする（docs/mobile-app.md の 6 章）
import { useEffect, useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useSession } from "../src/session";
import { Button, Field, Muted } from "../src/ui/parts";
import { useTheme } from "../src/ui/theme";

export default function Login() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { lastServer, loginWithBrowser, loginWithToken } = useSession();
  const [server, setServer] = useState(lastServer ?? "https://");
  const [token, setToken] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [busy, setBusy] = useState<"browser" | "token" | null>(null);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (lastServer) setServer(lastServer);
  }, [lastServer]);

  const run = async (kind: "browser" | "token") => {
    setBusy(kind);
    setError(undefined);
    try {
      if (kind === "browser") {
        if (!(await loginWithBrowser(server))) setError("ログインをやめました");
      } else await loginWithToken(server, token);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: t.bg }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView contentContainerStyle={[s.root, { paddingTop: insets.top + 48, paddingBottom: insets.bottom + 24 }]} keyboardShouldPersistTaps="handled">
        <Text style={[s.title, { color: t.text }]}>karakuri</Text>
        <Field label="サーバーの URL" value={server} onChangeText={setServer} autoCapitalize="none" autoCorrect={false} keyboardType="url" placeholder="https://karakuri.example.com" />
        <Button variant="primary" title="ブラウザでログイン" loading={busy === "browser"} disabled={!!busy} onPress={() => void run("browser")} />
        <Muted>ブラウザでいつものログインをしたあと、「この端末を登録しますか」で「登録する」を押すと、アプリに戻ります。</Muted>
        {error ? <Text style={{ color: t.danger }}>{error}</Text> : null}
        <View style={[s.sep, { backgroundColor: t.border }]} />
        {showToken ? (
          <>
            <Field label="個人用 API トークン" value={token} onChangeText={setToken} autoCapitalize="none" autoCorrect={false} secureTextEntry placeholder="krk_..." />
            <Muted>Web の「設定 → 一般 → 個人用 API トークン」で発行したもの。開発中の確かめ用です。</Muted>
            <Button title="トークンでログイン" loading={busy === "token"} disabled={!!busy || !token.trim()} onPress={() => void run("token")} />
          </>
        ) : (
          <Button variant="ghost" small title="トークンを貼り付けてログイン" onPress={() => setShowToken(true)} />
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const s = StyleSheet.create({
  root: { paddingHorizontal: 24, gap: 14, maxWidth: 520, width: "100%", alignSelf: "center" },
  title: { fontSize: 28, fontWeight: "700", marginBottom: 12 },
  sep: { height: StyleSheet.hairlineWidth, marginVertical: 8 },
});
