// 日付か時刻を選ぶ欄。押すと Android の日付・時刻の画面を出す。値は文字（YYYY-MM-DD か HH:MM）のまま扱う
import { Pressable, Text, type StyleProp, type ViewStyle } from "react-native";
import { DateTimePickerAndroid } from "@react-native-community/datetimepicker";
import { Calendar, Clock, X } from "lucide-react-native";
import { useTheme } from "./theme";

const pad = (n: number) => String(n).padStart(2, "0");

/** 欄の文字を Date にする。読めなければ今 */
function toDate(mode: "date" | "time", value: string): Date {
  const now = new Date();
  if (mode === "date") {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : now;
  }
  const m = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (m) now.setHours(Number(m[1]), Number(m[2]), 0, 0);
  return now;
}

const fromDate = (mode: "date" | "time", d: Date) => (mode === "date" ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` : `${pad(d.getHours())}:${pad(d.getMinutes())}`);

export function DateTimeField({
  mode,
  value,
  onChange,
  placeholder,
  disabled,
  clearable,
  accessibilityLabel,
  style,
}: {
  mode: "date" | "time";
  /** YYYY-MM-DD か HH:MM。空なら placeholder を出す */
  value: string;
  onChange(v: string): void;
  placeholder?: string;
  disabled?: boolean;
  /** 空に戻す × を出す */
  clearable?: boolean;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const t = useTheme();
  const Icon = mode === "date" ? Calendar : Clock;
  const open = () =>
    DateTimePickerAndroid.open({
      mode,
      value: toDate(mode, value),
      is24Hour: true,
      onChange: (e, d) => {
        if (e.type === "set" && d) onChange(fromDate(mode, d));
      },
    });
  return (
    <Pressable
      disabled={disabled}
      onPress={open}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={({ pressed }) => [
        {
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          // Web の <Input type="date|time"> と同じ h-9
          height: 36,
          borderWidth: 1,
          borderRadius: 8,
          paddingHorizontal: 12,
          borderColor: t.border,
          backgroundColor: disabled ? t.fieldDisabled : pressed ? t.secondaryHover : t.field,
        },
        style,
      ]}
    >
      <Icon size={14} color={t.muted} />
      <Text style={{ flex: 1, fontSize: 14, color: disabled ? t.fieldDisabledText : value ? t.text : t.placeholder }}>{value || placeholder}</Text>
      {clearable && value && !disabled ? (
        <Pressable onPress={() => onChange("")} hitSlop={8} accessibilityLabel="消す">
          <X size={14} color={t.muted} />
        </Pressable>
      ) : null}
    </Pressable>
  );
}
