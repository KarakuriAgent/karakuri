// 画面の下に出す短い知らせ。Web の lib/store.tsx の Toasts と同じ見た目
import { StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useToasts } from "../platform/toast";
import { useTheme } from "./theme";

export function Toasts() {
  const toasts = useToasts();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  if (!toasts.length) return null;
  return (
    <View pointerEvents="none" style={[s.wrap, { bottom: insets.bottom + 16 }]}>
      {toasts.map((x) => {
        // 失敗は赤、成功は緑、ほかは字の色の地（ライトは黒、ダークは白）
        const [bg, fg] = x.kind === "error" ? ["#dc2626", "#ffffff"] : x.kind === "success" ? ["#059669", "#ffffff"] : [t.primary, t.onPrimary];
        return (
          <View key={x.id} style={[s.toast, { backgroundColor: bg }]}>
            <Text style={[s.text, { color: fg }]}>{x.text}</Text>
          </View>
        );
      })}
    </View>
  );
}

const s = StyleSheet.create({
  // fixed inset-x-0 bottom-4 flex-col items-center gap-2 px-4
  wrap: { position: "absolute", left: 0, right: 0, paddingHorizontal: 16, alignItems: "center", gap: 8 },
  // max-w-lg rounded-lg px-4 py-2.5 text-sm shadow-lg
  toast: {
    maxWidth: 512,
    borderRadius: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
    boxShadow: "0px 10px 15px -3px rgba(0, 0, 0, 0.1), 0px 4px 6px -4px rgba(0, 0, 0, 0.1)",
  },
  text: { fontSize: 14, lineHeight: 20 },
});
