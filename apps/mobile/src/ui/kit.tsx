// Web の components/ui.tsx と同じ名前・同じ見た目の部品。設定などの画面を Web から移すときは、これに置き換える
// （div → View、className → style、<option> → options の配列、confirm() → confirmAsk()）
import { useState, type ReactNode } from "react";
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal as RNModal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Check, ChevronDown, X } from "lucide-react-native";
import { useTheme, type Theme } from "./theme";

export { numOrUndef, withoutBlankLines } from "@karakuri/client";

type Variant = "primary" | "secondary" | "ghost" | "danger";

function buttonColors(t: Theme, v: Variant) {
  switch (v) {
    case "primary":
      return { bg: t.primary, fg: t.onPrimary, border: t.primary };
    case "secondary":
      return { bg: t.field, fg: t.text, border: t.border };
    case "ghost":
      return { bg: "transparent", fg: t.muted, border: "transparent" };
    case "danger":
      return { bg: "transparent", fg: t.danger, border: "transparent" };
  }
}

/** Web の Button。icon には lucide-react-native のアイコンを渡す（色と大きさはここで合わせる） */
export function Button({
  variant = "secondary",
  size = "md",
  loading,
  icon: Icon,
  children,
  disabled,
  onPress,
  style,
  accessibilityLabel,
}: {
  variant?: Variant;
  size?: "sm" | "md";
  loading?: boolean;
  icon?: IconType;
  children?: ReactNode;
  disabled?: boolean;
  onPress?(): void;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
}) {
  const t = useTheme();
  const c = buttonColors(t, variant);
  const sm = size === "sm";
  const iconSize = sm ? 14 : 16;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      disabled={disabled || loading}
      onPress={onPress}
      style={({ pressed }) => [
        s.button,
        sm ? s.buttonSm : s.buttonMd,
        { backgroundColor: pressed && variant !== "primary" ? t.hover : c.bg, borderColor: c.border, opacity: disabled || loading ? 0.5 : pressed && variant === "primary" ? 0.8 : 1 },
        style,
      ]}
    >
      {loading ? <ActivityIndicator size="small" color={c.fg} /> : Icon ? <Icon size={iconSize} color={c.fg} /> : null}
      {children != null && children !== false ? <Text style={[s.buttonText, { color: c.fg, fontSize: sm ? 13 : 14 }]}>{children}</Text> : null}
    </Pressable>
  );
}

export type IconType = React.ComponentType<{ size?: number; color?: string; strokeWidth?: number }>;

function fieldStyle(t: Theme, disabled?: boolean) {
  return { borderColor: t.border, backgroundColor: disabled ? t.surface : t.field, color: disabled ? t.muted : t.text };
}

export function Input({ style, editable = true, ...rest }: TextInputProps) {
  const t = useTheme();
  return <TextInput placeholderTextColor={t.placeholder} editable={editable} {...rest} style={[s.field, s.input, fieldStyle(t, !editable), style]} />;
}

export function Textarea({ style, rows = 3, editable = true, ...rest }: TextInputProps & { rows?: number }) {
  const t = useTheme();
  return (
    <TextInput
      multiline
      textAlignVertical="top"
      placeholderTextColor={t.placeholder}
      editable={editable}
      {...rest}
      style={[s.field, s.textarea, { minHeight: rows * 24 + 16 }, fieldStyle(t, !editable), style]}
    />
  );
}

/** 文字列の配列を、1 行に 1 つで入力する。空の行は保存の前に除く（withoutBlankLines） */
export function ListInput({ value, onChange, ...rest }: Omit<TextInputProps, "value" | "onChange"> & { value: unknown; onChange(v: string[]): void; rows?: number }) {
  return (
    <Textarea
      autoCapitalize="none"
      autoCorrect={false}
      {...rest}
      style={{ fontFamily: mono }}
      value={Array.isArray(value) ? value.join("\n") : ""}
      onChangeText={(v) => onChange(v.split("\n"))}
    />
  );
}

export type Option<V extends string = string> = { value: V; label: string; disabled?: boolean };

/** Web の <select>。押すと、選ぶ一覧を下から出す */
export function Select<V extends string>({
  value,
  options,
  onChange,
  placeholder = "選んでください",
  disabled,
  title,
  style,
}: {
  value: V | undefined;
  options: Option<V>[];
  onChange(v: V): void;
  placeholder?: string;
  disabled?: boolean;
  title?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const current = options.find((o) => o.value === value);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        disabled={disabled}
        onPress={() => setOpen(true)}
        style={[s.field, s.input, s.select, { borderColor: t.border, backgroundColor: disabled ? t.surface : t.field }, style]}
      >
        <Text numberOfLines={1} style={{ flex: 1, fontSize: 14, color: current ? (disabled ? t.muted : t.text) : t.placeholder }}>
          {current?.label ?? placeholder}
        </Text>
        <ChevronDown size={16} color={t.muted} />
      </Pressable>
      <Modal open={open} onClose={() => setOpen(false)} title={title ?? placeholder}>
        {options.map((o) => (
          <Pressable
            key={o.value}
            disabled={o.disabled}
            onPress={() => {
              setOpen(false);
              onChange(o.value);
            }}
            style={({ pressed }) => [s.option, { backgroundColor: pressed ? t.hover : "transparent", opacity: o.disabled ? 0.5 : 1 }]}
          >
            <Text style={{ flex: 1, fontSize: 15, color: t.text }}>{o.label}</Text>
            {o.value === value ? <Check size={18} color={t.text} /> : null}
          </Pressable>
        ))}
      </Modal>
    </>
  );
}

/** Web の Checkbox。アプリでは切り替えのスイッチにする */
export function Checkbox({ label, checked, onChange, disabled }: { label: ReactNode; checked: boolean; onChange(v: boolean): void; disabled?: boolean }) {
  const t = useTheme();
  return (
    <Pressable disabled={disabled} onPress={() => onChange(!checked)} style={[s.check, { opacity: disabled ? 0.6 : 1 }]} accessibilityRole="switch" accessibilityState={{ checked, disabled }}>
      <View style={{ flex: 1 }}>{typeof label === "string" ? <Text style={{ fontSize: 14, color: t.text }}>{label}</Text> : label}</View>
      <Switch value={checked} disabled={disabled} onValueChange={onChange} trackColor={{ true: t.primary, false: t.surface2 }} thumbColor={checked ? t.onPrimary : undefined} />
    </Pressable>
  );
}

export function Field({ label, hint, children, style }: { label: string; hint?: ReactNode; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const t = useTheme();
  return (
    <View style={[{ gap: 6 }, style]}>
      <Text style={{ fontSize: 13, fontWeight: "500", color: t.label }}>{label}</Text>
      {children}
      {hint ? typeof hint === "string" ? <Text style={{ fontSize: 12, lineHeight: 17, color: t.muted }}>{hint}</Text> : hint : null}
    </View>
  );
}

export type Tone = "zinc" | "green" | "blue" | "amber" | "red";

export function Badge({ children, tone = "zinc" }: { children: ReactNode; tone?: Tone }) {
  const t = useTheme();
  const c = t.tones[tone];
  return (
    <View style={[s.badge, { backgroundColor: c.bg }]}>
      <Text style={{ fontSize: 11, fontWeight: "500", color: c.fg }}>{children}</Text>
    </View>
  );
}

/** Web の Card。Web で p-5 を付けていたところは、ここの padding（既定 20）で同じになる */
export function Card({ children, style, padding = 20 }: { children: ReactNode; style?: StyleProp<ViewStyle>; padding?: number }) {
  const t = useTheme();
  return <View style={[s.card, { borderColor: t.cardBorder, backgroundColor: t.card, padding }, style]}>{children}</View>;
}

/** カードの見出し（Web の <h2 className="font-medium">） */
export function H2({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  const t = useTheme();
  return <Text style={[{ fontSize: 15, fontWeight: "600", color: t.text }, style]}>{children}</Text>;
}

/** 小さな説明（Web の text-xs / text-sm text-zinc-500） */
export function Hint({ children, style, small }: { children: ReactNode; style?: StyleProp<TextStyle>; small?: boolean }) {
  const t = useTheme();
  return <Text style={[{ fontSize: small ? 12 : 13, lineHeight: small ? 17 : 19, color: t.muted }, style]}>{children}</Text>;
}

export function Txt({ children, style, numberOfLines }: { children: ReactNode; style?: StyleProp<TextStyle>; numberOfLines?: number }) {
  const t = useTheme();
  return (
    <Text numberOfLines={numberOfLines} style={[{ fontSize: 14, lineHeight: 20, color: t.text }, style]}>
      {children}
    </Text>
  );
}

/** 下から出る画面（Web の Modal は、スマホの幅では下から出る） */
export function Modal({ open, onClose, title, children, footer }: { open: boolean; onClose(): void; title: string; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <RNModal visible={open} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={s.backdropWrap}>
        <Pressable style={s.backdrop} onPress={onClose} accessibilityLabel="閉じる" />
        <View style={[s.sheet, { backgroundColor: t.sheet, paddingBottom: footer ? 0 : insets.bottom, marginTop: insets.top + 24 }]}>
          <View style={[s.sheetHead, { borderColor: t.cardBorder }]}>
            <Text style={{ flex: 1, fontSize: 16, fontWeight: "600", color: t.text }}>{title}</Text>
            <Pressable onPress={onClose} hitSlop={10} accessibilityLabel="閉じる">
              <X size={18} color={t.muted} />
            </Pressable>
          </View>
          <ScrollView style={{ flexGrow: 0 }} contentContainerStyle={s.sheetBody} keyboardShouldPersistTaps="handled">
            {children}
          </ScrollView>
          {footer ? <View style={[s.sheetFoot, { borderColor: t.cardBorder, paddingBottom: insets.bottom + 12 }]}>{footer}</View> : null}
        </View>
      </KeyboardAvoidingView>
    </RNModal>
  );
}

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  const t = useTheme();
  return (
    <View style={[s.empty, { borderColor: t.border }]}>
      <Text style={{ fontWeight: "500", fontSize: 15, color: t.text, textAlign: "center" }}>{title}</Text>
      {children ? <View style={{ marginTop: 4 }}>{typeof children === "string" ? <Hint style={{ textAlign: "center" }}>{children}</Hint> : children}</View> : null}
      {action ? <View style={{ marginTop: 16, alignItems: "center" }}>{action}</View> : null}
    </View>
  );
}

/** 区切り線で分けた一覧（Web の divide-y の ul） */
export function Rows({ children, bordered = true }: { children: ReactNode; bordered?: boolean }) {
  const t = useTheme();
  const items = (Array.isArray(children) ? children.flat() : [children]).filter((c) => c != null && c !== false);
  return (
    <View style={bordered ? [s.rows, { borderColor: t.cardBorder }] : undefined}>
      {items.map((c, i) => (
        <View key={i} style={i > 0 ? { borderTopWidth: StyleSheet.hairlineWidth, borderColor: t.cardBorder } : undefined}>
          {c}
        </View>
      ))}
    </View>
  );
}

/** Web の confirm()。はい なら true */
export function confirmAsk(message: string, { ok = "OK", destructive = false, title = "" }: { ok?: string; destructive?: boolean; title?: string } = {}): Promise<boolean> {
  return new Promise((resolve) =>
    Alert.alert(title, message, [
      { text: "やめる", style: "cancel", onPress: () => resolve(false) },
      { text: ok, style: destructive ? "destructive" : "default", onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(false) }),
  );
}

export const mono = Platform.select({ android: "monospace", ios: "Menlo", default: "monospace" });

const s = StyleSheet.create({
  button: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, borderRadius: 8, borderWidth: 1, alignSelf: "flex-start" },
  buttonMd: { minHeight: 38, paddingHorizontal: 14 },
  buttonSm: { minHeight: 32, paddingHorizontal: 10 },
  buttonText: { fontWeight: "500" },
  field: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, fontSize: 14 },
  input: { minHeight: 40 },
  textarea: { paddingVertical: 8, lineHeight: 22 },
  select: { flexDirection: "row", alignItems: "center", gap: 8 },
  option: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 12, paddingHorizontal: 8, borderRadius: 8 },
  check: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 40 },
  badge: { alignSelf: "flex-start", borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 },
  card: { borderWidth: 1, borderRadius: 12, gap: 16 },
  backdropWrap: { flex: 1, justifyContent: "flex-end" },
  backdrop: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.4)" },
  sheet: { borderTopLeftRadius: 16, borderTopRightRadius: 16, maxHeight: "100%", flexShrink: 1 },
  sheetHead: { flexDirection: "row", alignItems: "center", paddingHorizontal: 20, paddingVertical: 14, borderBottomWidth: StyleSheet.hairlineWidth },
  sheetBody: { paddingHorizontal: 20, paddingVertical: 16, gap: 16 },
  sheetFoot: { flexDirection: "row", justifyContent: "flex-end", gap: 8, paddingHorizontal: 20, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
  empty: { borderWidth: 1, borderStyle: "dashed", borderRadius: 12, paddingHorizontal: 24, paddingVertical: 40 },
  rows: { borderWidth: 1, borderRadius: 12, overflow: "hidden" },
});
