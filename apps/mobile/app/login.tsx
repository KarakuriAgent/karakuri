// サーバーの URL を入れてログインする（docs/mobile-app.md の 6 章）
import { useEffect, useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useSession } from "../src/session";
import { Button, Field, Hint, Input } from "../src/ui/kit";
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
        <View>
          <Text style={[s.title, { color: t.text }]}>karakuri</Text>
          <Text style={{ marginTop: 4, fontSize: 14, lineHeight: 20, color: t.subtle }}>サーバーにログインします</Text>
        </View>
        <Field label="サーバーの URL">
          <Input value={server} onChangeText={setServer} autoCapitalize="none" autoCorrect={false} keyboardType="url" placeholder="https://karakuri.example.com" />
        </Field>
        <View style={{ gap: 8 }}>
          <Button variant="primary" loading={busy === "browser"} disabled={!!busy} onPress={() => void run("browser")} style={s.wide}>
            ブラウザでログイン
          </Button>
          <Hint small>ブラウザでいつものログインをしたあと、「この端末を登録しますか」で「登録する」を押すと、アプリに戻ります。</Hint>
        </View>
        {error ? <Text style={{ fontSize: 14, lineHeight: 20, color: t.danger }}>{error}</Text> : null}
        <View style={[s.sep, { backgroundColor: t.cardBorder }]} />
        {showToken ? (
          <>
            <Field label="個人用 API トークン" hint="Web の「設定 → 一般 → 個人用 API トークン」で発行したもの。開発中の確かめ用です。">
              <Input value={token} onChangeText={setToken} autoCapitalize="none" autoCorrect={false} secureTextEntry placeholder="krk_..." />
            </Field>
            <Button loading={busy === "token"} disabled={!!busy || !token.trim()} onPress={() => void run("token")} style={s.wide}>
              トークンでログイン
            </Button>
          </>
        ) : (
          <Button variant="ghost" size="sm" onPress={() => setShowToken(true)}>
            トークンを貼り付けてログイン
          </Button>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const s = StyleSheet.create({
  // Web の設定の main と同じ余白（px-4）。字の大きさも設定の見出し（text-xl font-semibold tracking-tight）に合わせる
  root: { paddingHorizontal: 16, gap: 16, maxWidth: 448, width: "100%", alignSelf: "center" },
  title: { fontSize: 20, lineHeight: 28, fontWeight: "600", letterSpacing: -0.5 },
  wide: { alignSelf: "stretch" },
  sep: { height: 1, marginVertical: 4 },
});
