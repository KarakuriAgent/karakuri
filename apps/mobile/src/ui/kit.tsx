// Web の components/ui.tsx と同じ名前・同じ見た目の部品。設定などの画面を Web から移すときは、これに置き換える
// （div → View、className → style、<option> → options の配列、confirm() → confirmAsk()）
import { useRef, useState, type ReactNode } from "react";
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal as RNModal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  type StyleProp,
  type ScrollViewInstance,
  type TextInputProps,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Check, ChevronDown, X } from "lucide-react-native";
import { useTheme, type Theme } from "./theme";

export { numOrUndef, withoutBlankLines } from "@karakuri/client";

type Variant = "primary" | "secondary" | "ghost" | "danger";

/** 色。押したときは Web の hover の色にする */
function buttonColors(t: Theme, v: Variant, pressed: boolean) {
  switch (v) {
    case "primary":
      return { bg: pressed ? t.primaryHover : t.primary, fg: t.onPrimary, border: "transparent" };
    case "secondary":
      return { bg: pressed ? t.secondaryHover : t.field, fg: t.secondaryText, border: t.border };
    case "ghost":
      return { bg: pressed ? t.hover : "transparent", fg: pressed ? t.text : t.muted, border: "transparent" };
    case "danger":
      return { bg: pressed ? t.dangerHover : "transparent", fg: t.danger, border: "transparent" };
  }
}

/** Web の Button。icon には lucide-react-native のアイコンを渡す（色と大きさ size-4 はここで合わせる） */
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
  iconSize,
}: {
  variant?: Variant;
  size?: "sm" | "md";
  loading?: boolean;
  icon?: IconType;
  /** 既定は Web でよく使う大きさ（md は size-4、sm は size-3.5） */
  iconSize?: number;
  children?: ReactNode;
  disabled?: boolean;
  onPress?(): void;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
}) {
  const t = useTheme();
  const sm = size === "sm";
  const off = disabled || loading;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: !!off, busy: !!loading }}
      disabled={off}
      onPress={onPress}
      style={({ pressed }) => {
        const c = buttonColors(t, variant, pressed);
        // 枠のない Web の色では、枠の 1px を余白から引いて同じ幅にする
        const pad = (sm ? 10 : 14) - (variant === "secondary" ? 0 : 1);
        return [s.button, sm ? s.buttonSm : s.buttonMd, { paddingHorizontal: pad, backgroundColor: c.bg, borderColor: c.border, opacity: off ? 0.5 : 1 }, style];
      }}
    >
      {({ pressed }) => {
        const c = buttonColors(t, variant, pressed);
        return (
          <>
            {loading ? <Spinner color={c.fg} /> : Icon ? <Icon size={iconSize ?? (sm ? 14 : 16)} color={c.fg} /> : null}
            {children != null && children !== false ? <Text style={[s.buttonText, { color: c.fg, fontSize: sm ? 13 : 14 }]}>{children}</Text> : null}
          </>
        );
      }}
    </Pressable>
  );
}

/** Web の Loader2（size-4 animate-spin）。ActivityIndicator は大きさを細かく決められないので、16 の枠に入れる */
function Spinner({ color }: { color: string }) {
  return (
    <View style={{ width: 16, height: 16, alignItems: "center", justifyContent: "center" }}>
      <ActivityIndicator size="small" color={color} style={{ transform: [{ scale: 0.8 }] }} />
    </View>
  );
}

export type IconType = React.ComponentType<{ size?: number; color?: string; strokeWidth?: number }>;

/** 欄の枠の色。選んでいるときは Web の focus:border-zinc-500 focus:ring-2 */
function fieldStyle(t: Theme, disabled?: boolean, focused?: boolean): TextStyle & ViewStyle {
  return {
    borderColor: focused ? t.focusBorder : t.border,
    backgroundColor: disabled ? t.fieldDisabled : t.field,
    color: disabled ? t.fieldDisabledText : t.text,
    boxShadow: focused ? [{ offsetX: 0, offsetY: 0, blurRadius: 0, spreadDistance: 2, color: t.focusRing }] : undefined,
  };
}

function useFocus(rest: Pick<TextInputProps, "onFocus" | "onBlur">) {
  const [focused, setFocused] = useState(false);
  return {
    focused,
    onFocus: ((e) => {
      setFocused(true);
      rest.onFocus?.(e);
    }) as TextInputProps["onFocus"],
    onBlur: ((e) => {
      setFocused(false);
      rest.onBlur?.(e);
    }) as TextInputProps["onBlur"],
  };
}

export function Input({ style, editable = true, ...rest }: TextInputProps) {
  const t = useTheme();
  const { focused, ...focus } = useFocus(rest);
  return <TextInput placeholderTextColor={t.placeholder} editable={editable} {...rest} {...focus} style={[s.field, s.input, fieldStyle(t, !editable, focused), style]} />;
}

export function Textarea({ style, rows = 3, editable = true, ...rest }: TextInputProps & { rows?: number }) {
  const t = useTheme();
  const { focused, ...focus } = useFocus(rest);
  return (
    <TextInput
      multiline
      textAlignVertical="top"
      placeholderTextColor={t.placeholder}
      editable={editable}
      {...rest}
      {...focus}
      style={[s.field, s.textarea, { minHeight: rows * 24 + 18 }, fieldStyle(t, !editable, focused), style]}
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

/** Web の <select>。押すと、Android の Chrome と同じく真ん中に選ぶ一覧を出す */
export function Select<V extends string>({
  value,
  options,
  onChange,
  placeholder = "選んでください",
  disabled,
  title,
  style,
  size = "md",
}: {
  value: V | undefined;
  options: Option<V>[];
  onChange(v: V): void;
  placeholder?: string;
  disabled?: boolean;
  title?: string;
  style?: StyleProp<ViewStyle>;
  /** sm は Web の !h-8 text-[13px] w-auto（一番長い選択肢の幅） */
  size?: "sm" | "md";
}) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  // w-auto の <select> は、一番長い選択肢に合わせた幅になる
  const [widest, setWidest] = useState<number>();
  const sm = size === "sm";
  const current = options.find((o) => o.value === value);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={title}
        disabled={disabled}
        onPress={() => setOpen(true)}
        style={[s.field, s.input, s.select, fieldStyle(t, disabled, open), sm && s.selectSm, style]}
      >
        <Text numberOfLines={1} style={{ flex: sm ? undefined : 1, flexShrink: 1, minWidth: sm ? widest : undefined, fontSize: sm ? 13 : 14, color: current ? (disabled ? t.fieldDisabledText : t.text) : t.placeholder }}>
          {current?.label ?? placeholder}
        </Text>
        <ChevronDown size={16} color={t.muted} />
        {sm ? (
          <View pointerEvents="none" style={s.measure}>
            <View style={{ alignSelf: "flex-start" }} onLayout={(e) => setWidest(Math.ceil(e.nativeEvent.layout.width))}>
              {[...options.map((o) => o.label), ...(current ? [] : [placeholder])].map((label, i) => (
                <Text key={i} numberOfLines={1} style={{ fontSize: 13 }}>
                  {label}
                </Text>
              ))}
            </View>
          </View>
        ) : null}
      </Pressable>
      <SelectDialog open={open} onClose={() => setOpen(false)} title={title} options={options} value={value} onPick={(v) => (setOpen(false), onChange(v))} />
    </>
  );
}

/** Android の Chrome の <select> の一覧。角の丸いダイアログに、丸い印の並び。外を押すとやめる */
function SelectDialog<V extends string>({ open, onClose, title, options, value, onPick }: { open: boolean; onClose(): void; title?: string; options: Option<V>[]; value: V | undefined; onPick(v: V): void }) {
  const t = useTheme();
  const { width, height } = useWindowDimensions();
  const list = useRef<ScrollViewInstance>(null);
  return (
    <RNModal visible={open} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <View style={s.dialogWrap}>
        <Pressable style={[s.backdrop, { backgroundColor: t.dialogScrim }]} onPress={onClose} accessibilityLabel="閉じる" />
        <View style={[s.dialog, { backgroundColor: t.dialog, width: Math.min(width - 48, 560), maxHeight: height * 0.8 }]}>
          {title ? <Text style={[s.dialogTitle, { color: t.dialogText }]}>{title}</Text> : null}
          <ScrollView ref={list} style={{ flexGrow: 0, flexShrink: 1 }} contentContainerStyle={{ paddingVertical: 8 }}>
            {options.map((o) => {
              const on = o.value === value;
              return (
                <Pressable
                  key={o.value}
                  disabled={o.disabled}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: on, disabled: o.disabled }}
                  onPress={() => onPick(o.value)}
                  // 選んでいるものが見えるところまで動かす
                  onLayout={on ? (e) => list.current?.scrollTo({ y: Math.max(0, e.nativeEvent.layout.y - 96), animated: false }) : undefined}
                  style={({ pressed }) => [s.radioRow, pressed && { backgroundColor: t.hover }, o.disabled && { opacity: 0.38 }]}
                >
                  <View style={[s.radio, { borderColor: on ? t.radio : t.radioOff }]}>{on ? <View style={[s.radioDot, { backgroundColor: t.radio }]} /> : null}</View>
                  <Text style={{ flex: 1, fontSize: 16, lineHeight: 24, color: t.dialogText }}>{o.label}</Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      </View>
    </RNModal>
  );
}

/** Web の Checkbox（size-4 の四角と、右に言葉。accent-zinc-900） */
export function Checkbox({ label, checked, onChange, disabled }: { label: ReactNode; checked: boolean; onChange(v: boolean): void; disabled?: boolean }) {
  const t = useTheme();
  return (
    <Pressable
      disabled={disabled}
      onPress={() => onChange(!checked)}
      hitSlop={6}
      style={[s.check, { opacity: disabled ? 0.6 : 1 }]}
      accessibilityRole="checkbox"
      accessibilityState={{ checked, disabled }}
    >
      <View style={[s.box, checked ? { backgroundColor: t.primary, borderColor: t.primary } : { borderColor: t.checkBorder, backgroundColor: t.field }]}>
        {checked ? <Check size={12} strokeWidth={3} color={t.onPrimary} /> : null}
      </View>
      {typeof label === "string" ? <Text style={{ flexShrink: 1, fontSize: 14, lineHeight: 20, color: t.text }}>{label}</Text> : <View style={{ flexShrink: 1 }}>{label}</View>}
    </Pressable>
  );
}

export function Field({ label, hint, children, style }: { label: string; hint?: ReactNode; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const t = useTheme();
  return (
    <View style={[{ gap: 6 }, style]}>
      <Text style={{ fontSize: 13, lineHeight: 19, fontWeight: "500", color: t.label }}>{label}</Text>
      {children}
      {hint ? typeof hint === "string" ? <Text style={{ fontSize: 12, lineHeight: 16, color: t.subtle }}>{hint}</Text> : hint : null}
    </View>
  );
}

export type Tone = "zinc" | "green" | "blue" | "amber" | "red";

export function Badge({ children, tone = "zinc" }: { children: ReactNode; tone?: Tone }) {
  const t = useTheme();
  const c = t.tones[tone];
  return (
    <View style={[s.badge, { backgroundColor: c.bg }]}>
      <Text style={{ fontSize: 11, lineHeight: 16, fontWeight: "500", color: c.fg }}>{children}</Text>
    </View>
  );
}

/** Web の Card。Web で p-5 を付けていたところは、ここの padding（既定 20）で同じになる */
export function Card({ children, style, padding = 20 }: { children: ReactNode; style?: StyleProp<ViewStyle>; padding?: number }) {
  const t = useTheme();
  return <View style={[s.card, { borderColor: t.cardBorder, backgroundColor: t.card, padding }, style]}>{children}</View>;
}

/** カードの見出し（Web の <h2 className="font-medium">。text-base） */
export function H2({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  const t = useTheme();
  return <Text style={[{ fontSize: 16, lineHeight: 24, fontWeight: "500", color: t.text }, style]}>{children}</Text>;
}

/** 小さな説明（Web の text-xs / text-sm text-zinc-500。ダークでも同じ色） */
export function Hint({ children, style, small, numberOfLines }: { children: ReactNode; style?: StyleProp<TextStyle>; small?: boolean; numberOfLines?: number }) {
  const t = useTheme();
  return <Text numberOfLines={numberOfLines} style={[{ fontSize: small ? 12 : 14, lineHeight: small ? 16 : 20, color: t.subtle }, style]}>{children}</Text>;
}

export function Txt({ children, style, numberOfLines }: { children: ReactNode; style?: StyleProp<TextStyle>; numberOfLines?: number }) {
  const t = useTheme();
  return (
    <Text numberOfLines={numberOfLines} style={[{ fontSize: 14, lineHeight: 20, color: t.text }, style]}>
      {children}
    </Text>
  );
}

/**
 * 下から出る画面（Web の Modal は、スマホの幅では下から出る。items-end・rounded-t-2xl・max-h-[92vh]）。
 * Web は出し入れに動きを付けていないので、ここも付けない
 */
export function Modal({ open, onClose, title, children, footer }: { open: boolean; onClose(): void; title: string; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  return (
    <RNModal visible={open} transparent animationType="none" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={s.backdropWrap}>
        <Pressable style={s.backdrop} onPress={onClose} accessibilityLabel="閉じる" />
        <View style={[s.sheet, { backgroundColor: t.sheet, maxHeight: Math.min(height * 0.92, height - insets.top) }]}>
          <View style={[s.sheetHead, { borderColor: t.cardBorder }]}>
            <Text style={{ flex: 1, fontSize: 16, lineHeight: 24, fontWeight: "600", color: t.text }}>{title}</Text>
            <Pressable onPress={onClose} hitSlop={8} accessibilityLabel="閉じる" style={({ pressed }) => [s.close, pressed && { backgroundColor: t.hover }]}>
              <X size={16} color={t.subtle} />
            </Pressable>
          </View>
          <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} contentContainerStyle={[s.sheetBody, !footer && { paddingBottom: 16 + insets.bottom }]} keyboardShouldPersistTaps="handled">
            {children}
          </ScrollView>
          {footer ? <View style={[s.sheetFoot, { borderColor: t.cardBorder, paddingBottom: 12 + insets.bottom }]}>{footer}</View> : null}
        </View>
      </KeyboardAvoidingView>
    </RNModal>
  );
}

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  const t = useTheme();
  return (
    <View style={[s.empty, { borderColor: t.border }]}>
      <Text style={{ fontWeight: "500", fontSize: 16, lineHeight: 24, color: t.text, textAlign: "center" }}>{title}</Text>
      {children ? <View style={{ marginTop: 4 }}>{typeof children === "string" ? <Hint style={{ textAlign: "center" }}>{children}</Hint> : children}</View> : null}
      {action ? <View style={{ marginTop: 16, alignItems: "center" }}>{action}</View> : null}
    </View>
  );
}

/** 区切り線で分けた一覧（Web の divide-y の ul。rounded-xl border） */
export function Rows({ children, bordered = true }: { children: ReactNode; bordered?: boolean }) {
  const t = useTheme();
  const items = (Array.isArray(children) ? children.flat() : [children]).filter((c) => c != null && c !== false);
  return (
    <View style={bordered ? [s.rows, { borderColor: t.cardBorder }] : undefined}>
      {items.map((c, i) => (
        <View key={i} style={i > 0 ? { borderTopWidth: 1, borderColor: t.cardBorder } : undefined}>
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
  buttonMd: { minHeight: 36 },
  buttonSm: { minHeight: 32 },
  buttonText: { fontWeight: "500", lineHeight: 20 },
  field: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, fontSize: 14 },
  input: { height: 36, paddingVertical: 0 },
  textarea: { paddingVertical: 8, lineHeight: 24 },
  select: { flexDirection: "row", alignItems: "center", gap: 8, paddingRight: 10 },
  selectSm: { height: 32, alignSelf: "flex-start", paddingLeft: 10 },
  // 測るだけの、見えない選択肢の並び
  measure: { position: "absolute", left: 0, top: 0, width: 2000, height: 0, overflow: "hidden", opacity: 0 },
  // Material のダイアログ（角 28、両脇 24 の余白、1 行 48 以上）
  dialogWrap: { flex: 1, alignItems: "center", justifyContent: "center" },
  dialog: { borderRadius: 28, overflow: "hidden", boxShadow: [{ offsetX: 0, offsetY: 4, blurRadius: 16, spreadDistance: 0, color: "rgba(0,0,0,0.2)" }] },
  dialogTitle: { paddingHorizontal: 24, paddingTop: 24, paddingBottom: 8, fontSize: 20, lineHeight: 28 },
  radioRow: { flexDirection: "row", alignItems: "center", gap: 20, minHeight: 48, paddingVertical: 12, paddingHorizontal: 24 },
  radio: { width: 20, height: 20, borderRadius: 10, borderWidth: 2, alignItems: "center", justifyContent: "center" },
  radioDot: { width: 10, height: 10, borderRadius: 5 },
  check: { flexDirection: "row", alignItems: "center", gap: 8, alignSelf: "flex-start", maxWidth: "100%" },
  box: { width: 16, height: 16, borderRadius: 3, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  badge: { alignSelf: "flex-start", borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 },
  card: { borderWidth: 1, borderRadius: 12, gap: 16 },
  backdropWrap: { flex: 1, justifyContent: "flex-end" },
  backdrop: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.4)" },
  sheet: {
    width: "100%",
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    flexShrink: 1,
    // shadow-2xl
    boxShadow: [{ offsetX: 0, offsetY: 25, blurRadius: 50, spreadDistance: -12, color: "rgba(0,0,0,0.25)" }],
  },
  sheetHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 20, paddingVertical: 14, borderBottomWidth: 1 },
  close: { borderRadius: 6, padding: 4 },
  sheetBody: { paddingHorizontal: 20, paddingVertical: 16, gap: 16 },
  sheetFoot: { flexDirection: "row", justifyContent: "flex-end", gap: 8, paddingHorizontal: 20, paddingTop: 12, borderTopWidth: 1 },
  empty: { borderWidth: 1, borderStyle: "dashed", borderRadius: 12, paddingHorizontal: 24, paddingVertical: 40 },
  rows: { borderWidth: 1, borderRadius: 12, overflow: "hidden" },
});
