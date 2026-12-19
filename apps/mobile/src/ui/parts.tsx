// ボタン・入力欄などの部品。画面はこれを組み合わせて作る（docs/mobile-app.md の 5 章）
import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View, type TextInputProps, type ViewStyle } from "react-native";
import { useTheme } from "./theme";

export function Button({
  title,
  onPress,
  variant = "default",
  disabled,
  loading,
  small,
  style,
}: {
  title: string;
  onPress(): void;
  variant?: "default" | "primary" | "danger" | "ghost";
  disabled?: boolean;
  loading?: boolean;
  small?: boolean;
  style?: ViewStyle;
}) {
  const t = useTheme();
  const bg = variant === "primary" ? t.primary : variant === "danger" ? t.danger : "transparent";
  const fg = variant === "primary" ? t.onPrimary : variant === "danger" ? "#fff" : t.text;
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled || loading}
      onPress={onPress}
      style={({ pressed }) => [
        s.button,
        small && s.small,
        { backgroundColor: bg, borderColor: variant === "ghost" ? "transparent" : variant === "default" ? t.border : bg, opacity: disabled ? 0.5 : pressed ? 0.7 : 1 },
        style,
      ]}
    >
      {loading ? <ActivityIndicator size="small" color={fg} /> : <Text style={[s.buttonText, small && s.smallText, { color: fg }]}>{title}</Text>}
    </Pressable>
  );
}

export function Field(props: TextInputProps & { label?: string }) {
  const t = useTheme();
  const { label, style, ...rest } = props;
  return (
    <View style={s.field}>
      {label ? <Text style={[s.label, { color: t.muted }]}>{label}</Text> : null}
      <TextInput placeholderTextColor={t.muted} {...rest} style={[s.input, { color: t.text, borderColor: t.border, backgroundColor: t.bg }, style]} />
    </View>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  const t = useTheme();
  return <View style={[s.card, { borderColor: t.border, backgroundColor: t.bg }, style]}>{children}</View>;
}

export function Muted({ children, style }: { children: ReactNode; style?: object }) {
  const t = useTheme();
  return <Text style={[{ color: t.muted, fontSize: 13, lineHeight: 19 }, style]}>{children}</Text>;
}

export function Dot({ color }: { color: string }) {
  return <View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: color }} />;
}

const s = StyleSheet.create({
  button: { minHeight: 44, paddingHorizontal: 16, borderRadius: 10, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  small: { minHeight: 34, paddingHorizontal: 12, borderRadius: 8 },
  buttonText: { fontSize: 15, fontWeight: "600" },
  smallText: { fontSize: 13 },
  field: { gap: 6 },
  label: { fontSize: 13 },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15 },
  card: { borderWidth: 1, borderRadius: 12, padding: 12, gap: 8 },
});
