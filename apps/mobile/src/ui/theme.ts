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
};

export const useTheme = (): Theme => (useColorScheme() === "dark" ? dark : light);
