// ホーム画面のウィジェット。メインの Bot と、決めることが残っているか。押すとメインの Bot の会話を開く
import { FlexWidget, TextWidget } from "react-native-android-widget";
import type { WidgetSnapshot } from "./snapshot";

export const WIDGET_NAME = "Main";

const colors = {
  light: { bg: "#ffffff", text: "#18181b", muted: "#71717a", warn: "#b45309", warnBg: "#fffbeb", unread: "#2563eb", border: "#e4e4e7" },
  dark: { bg: "#202124", text: "#f4f4f5", muted: "#a1a1aa", warn: "#fbbf24", warnBg: "#2a2110", unread: "#60a5fa", border: "#3f3f46" },
} as const;

type Hex = `#${string}`;

function View({ s, c }: { s: WidgetSnapshot | undefined; c: (typeof colors)["light" | "dark"] }) {
  const main = s?.main;
  const status = !s
    ? "開くと読み込みます"
    : !main
      ? "メインの Bot がありません"
      : main.running
        ? "作業中…"
        : main.unread
          ? "新しい返事があります"
          : "話しかける";
  return (
    <FlexWidget
      clickAction="OPEN_URI"
      clickActionData={{ uri: "app.karakuri.mobile:///" }}
      accessibilityLabel="メインの Bot を開く"
      style={{ height: "match_parent", width: "match_parent", backgroundColor: c.bg as Hex, borderRadius: 20, padding: 14, flexDirection: "column", justifyContent: "space-between" }}
    >
      <FlexWidget style={{ flexDirection: "column" }}>
        <TextWidget text="karakuri" style={{ fontSize: 11, color: c.muted as Hex }} />
        <TextWidget text={main?.name ?? "karakuri"} maxLines={1} truncate="END" style={{ fontSize: 17, fontWeight: "600", color: c.text as Hex }} />
        <TextWidget text={status} maxLines={1} truncate="END" style={{ fontSize: 13, color: (main?.unread ? c.unread : c.muted) as Hex }} />
      </FlexWidget>
      <FlexWidget style={{ flexDirection: "row", flexGap: 6 }}>
        {s && s.waiting > 0 ? (
          <FlexWidget style={{ backgroundColor: c.warnBg as Hex, borderRadius: 10, paddingHorizontal: 8, paddingVertical: 3 }}>
            <TextWidget text={`決めること ${s.waiting} 件`} style={{ fontSize: 12, color: c.warn as Hex }} />
          </FlexWidget>
        ) : null}
        {s && s.unreadOthers > 0 ? (
          <FlexWidget style={{ borderColor: c.border as Hex, borderWidth: 1, borderRadius: 10, paddingHorizontal: 8, paddingVertical: 3 }}>
            <TextWidget text={`ほかに新着 ${s.unreadOthers}`} style={{ fontSize: 12, color: c.unread as Hex }} />
          </FlexWidget>
        ) : null}
      </FlexWidget>
    </FlexWidget>
  );
}

export function mainWidget(s: WidgetSnapshot | undefined) {
  return { light: <View s={s} c={colors.light} />, dark: <View s={s} c={colors.dark} /> };
}
