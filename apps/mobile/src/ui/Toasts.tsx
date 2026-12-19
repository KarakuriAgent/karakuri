import { StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useToasts } from "../platform/toast";

export function Toasts() {
  const toasts = useToasts();
  const insets = useSafeAreaInsets();
  if (!toasts.length) return null;
  return (
    <View pointerEvents="none" style={[s.wrap, { bottom: insets.bottom + 80 }]}>
      {toasts.map((t) => (
        <View key={t.id} style={[s.toast, { backgroundColor: t.kind === "error" ? "#dc2626" : t.kind === "success" ? "#059669" : "#27272a" }]}>
          <Text style={s.text}>{t.text}</Text>
        </View>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { position: "absolute", left: 16, right: 16, alignItems: "center", gap: 8 },
  toast: { borderRadius: 10, paddingHorizontal: 14, paddingVertical: 10, maxWidth: 520 },
  text: { color: "#fff", fontSize: 14 },
});
