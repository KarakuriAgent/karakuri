// 設定の 1 画面の枠。上に戻るボタンと見出し、下は縦に流れる中身（Web の SettingsPage の main と同じ）
import type { ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ArrowLeft } from "lucide-react-native";
import { useTheme } from "../ui/theme";

export function back(fallback = "/") {
  if (router.canGoBack()) router.back();
  else router.replace(fallback as never);
}

export function Page({ title, desc, children, fallback = "/settings", scroll = true }: { title: string; desc?: string; children: ReactNode; fallback?: string; scroll?: boolean }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <View style={[s.header, { paddingTop: insets.top + 6, borderColor: t.cardBorder }]}>
        <Pressable onPress={() => back(fallback)} style={s.back} hitSlop={6} accessibilityLabel="戻る">
          <ArrowLeft size={20} color={t.text} />
        </Pressable>
        <Text style={[s.title, { color: t.text }]} numberOfLines={1}>
          {title}
        </Text>
      </View>
      {scroll ? (
        <ScrollView contentContainerStyle={[s.body, { paddingBottom: insets.bottom + 32 }]} keyboardShouldPersistTaps="handled">
          {desc ? <Text style={[s.desc, { color: t.muted }]}>{desc}</Text> : null}
          {children}
        </ScrollView>
      ) : (
        <View style={{ flex: 1, paddingBottom: insets.bottom }}>{children}</View>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingBottom: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  back: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  title: { flex: 1, fontSize: 18, fontWeight: "600" },
  body: { paddingHorizontal: 16, paddingTop: 16, gap: 24 },
  desc: { fontSize: 13, lineHeight: 19, marginBottom: -8 },
});
