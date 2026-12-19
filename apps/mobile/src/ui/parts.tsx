// ボタン・入力欄などの部品。画面はこれを組み合わせて作る（docs/mobile-app.md の 5 章）
import type { ReactNode } from "react";
import { StyleSheet, Text, View, type TextInputProps, type ViewStyle } from "react-native";
import { Button as KitButton, Field as KitField, Input } from "./kit";
import { useTheme } from "./theme";

/** 古い形の Button。見た目は Web と同じ kit の Button に任せる（default は secondary、small は sm） */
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
  return (
    <KitButton variant={variant === "default" ? "secondary" : variant} size={small ? "sm" : "md"} disabled={disabled} loading={loading} onPress={onPress} style={style}>
      {title}
    </KitButton>
  );
}

/** 古い形の入力欄。見た目は kit の Field と Input に任せる */
export function Field(props: TextInputProps & { label?: string }) {
  const { label, ...rest } = props;
  if (!label) return <Input {...rest} />;
  return (
    <KitField label={label}>
      <Input {...rest} />
    </KitField>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  const t = useTheme();
  return <View style={[s.card, { borderColor: t.cardBorder, backgroundColor: t.card }, style]}>{children}</View>;
}

export function Muted({ children, style }: { children: ReactNode; style?: object }) {
  const t = useTheme();
  return <Text style={[{ color: t.muted, fontSize: 13, lineHeight: 19 }, style]}>{children}</Text>;
}

export function Dot({ color }: { color: string }) {
  return <View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: color }} />;
}

const s = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 12, padding: 12, gap: 8 },
});
