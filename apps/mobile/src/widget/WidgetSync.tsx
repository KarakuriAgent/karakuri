// アプリが開いている間、ウィジェットの中身を今の状態に合わせる
import { useEffect } from "react";
import { Platform } from "react-native";
import { requestWidgetUpdate } from "react-native-android-widget";
import { useApp } from "@karakuri/client/react";
import { mainWidget, WIDGET_NAME } from "./MainWidget";
import { saveSnapshot, snapshotOf } from "./snapshot";

export function WidgetSync() {
  const { loaded, bots, settings, approvals, questions } = useApp();
  useEffect(() => {
    if (Platform.OS !== "android" || !loaded) return;
    const t = setTimeout(() => {
      const s = snapshotOf({ bots, settings, approvals, questions });
      void saveSnapshot(s)
        .then(() => requestWidgetUpdate({ widgetName: WIDGET_NAME, renderWidget: () => mainWidget(s) }))
        .catch(() => {});
    }, 1000);
    return () => clearTimeout(t);
  }, [loaded, bots, settings, approvals, questions]);
  return null;
}

/** ログアウトしたとき。ウィジェットをログイン前の表示に戻す */
export async function clearWidget(): Promise<void> {
  if (Platform.OS !== "android") return;
  await saveSnapshot({ waiting: 0, unreadOthers: 0, at: new Date().toISOString() }).catch(() => {});
  await requestWidgetUpdate({ widgetName: WIDGET_NAME, renderWidget: () => mainWidget(undefined) }).catch(() => {});
}
