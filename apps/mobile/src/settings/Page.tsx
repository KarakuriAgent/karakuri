// 上に見出しのある 1 画面の枠（プラグインの画面・共有）。見出しは Web のプラグインの画面の header と同じ形
// （border-b px-4 py-3、左にボタン、font-semibold の見出しと text-xs の小見出し）。設定は SettingsScreen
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

export function Page({
  title,
  sub,
  desc,
  children,
  fallback = "/settings",
  scroll = true,
}: {
  title: string;
  /** 見出しの下の小さな字（Web の text-xs text-zinc-500） */
  sub?: string;
  desc?: string;
  children: ReactNode;
  fallback?: string;
  scroll?: boolean;
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <View style={[s.header, { paddingTop: insets.top + 12, borderColor: t.cardBorder }]}>
        <Pressable onPress={() => back(fallback)} style={({ pressed }) => [s.back, pressed && { backgroundColor: t.hover }]} hitSlop={6} accessibilityLabel="戻る">
          <ArrowLeft size={20} color={t.label} />
        </Pressable>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={[s.title, { color: t.text }]} numberOfLines={1}>
            {title}
          </Text>
          {sub ? (
            <Text style={{ fontSize: 12, lineHeight: 16, color: t.subtle }} numberOfLines={1}>
              {sub}
            </Text>
          ) : null}
        </View>
      </View>
      {scroll ? (
        <ScrollView contentContainerStyle={[s.body, { paddingBottom: insets.bottom + 32 }]} keyboardShouldPersistTaps="handled">
          {desc ? <Text style={[s.desc, { color: t.subtle }]}>{desc}</Text> : null}
          {children}
        </ScrollView>
      ) : (
        <View style={{ flex: 1, paddingBottom: insets.bottom }}>{children}</View>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingBottom: 12, borderBottomWidth: 1 },
  back: { padding: 6, borderRadius: 8 },
  title: { fontSize: 16, lineHeight: 24, fontWeight: "600" },
  body: { paddingHorizontal: 16, paddingTop: 24, gap: 16 },
  desc: { fontSize: 14, lineHeight: 20 },
});
