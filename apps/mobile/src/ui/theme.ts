// 色。Web と同じ考え方（ライトとダーク、Bot のアイコンの色を吹き出しに使う）
import { useColorScheme } from "react-native";

const light = {
  bg: "#ffffff",
  surface: "#f4f4f5",
  surface2: "#e4e4e7",
  border: "#d4d4d8",
  text: "#18181b",
  muted: "#71717a",
  primary: "#18181b",
  onPrimary: "#ffffff",
  danger: "#dc2626",
  success: "#059669",
  warn: "#d97706",
  warnBg: "#fffbeb",
  link: "#2563eb",
  unread: "#3b82f6",
  code: "#f4f4f5",
  // Web の zinc の色（components/ui.tsx と同じ）
  field: "#ffffff",
  placeholder: "#a1a1aa",
  label: "#3f3f46",
  hover: "#f4f4f5",
  card: "#ffffff",
  cardBorder: "#e4e4e7",
  sheet: "#ffffff",
  side: "#fafafa",
  selected: "#e4e4e7cc",
  tones: {
    zinc: { bg: "#f4f4f5", fg: "#3f3f46" },
    green: { bg: "#ecfdf5", fg: "#047857" },
    blue: { bg: "#eff6ff", fg: "#1d4ed8" },
    amber: { bg: "#fffbeb", fg: "#92400e" },
    red: { bg: "#fef2f2", fg: "#b91c1c" },
  },
};

export type Theme = typeof light;

const dark: Theme = {
  bg: "#191919",
  surface: "#27272a",
  surface2: "#34383c",
  border: "#3f3f46",
  text: "#f4f4f5",
  muted: "#a1a1aa",
  primary: "#f4f4f5",
  onPrimary: "#18181b",
  danger: "#f87171",
  success: "#34d399",
  warn: "#fbbf24",
  warnBg: "#2a2110",
  link: "#60a5fa",
  unread: "#60a5fa",
  code: "#27272a",
  field: "#18181b",
  placeholder: "#71717a",
  label: "#d4d4d8",
  hover: "#27272a",
  card: "#18181b80",
  cardBorder: "#27272a",
  sheet: "#18181b",
  side: "#18181b",
  selected: "#27272a",
  tones: {
    zinc: { bg: "#27272a", fg: "#d4d4d8" },
    green: { bg: "#022c22", fg: "#6ee7b7" },
    blue: { bg: "#172554", fg: "#93c5fd" },
    amber: { bg: "#451a03", fg: "#fcd34d" },
    red: { bg: "#450a0a", fg: "#fca5a5" },
  },
};

export const useTheme = (): Theme => (useColorScheme() === "dark" ? dark : light);
