// ウィジェットの描き直し。アプリが閉じていても、画面を作らずに動く（index.ts で登録する）
import type { WidgetTaskHandler } from "react-native-android-widget";
import { loadSession } from "../session";
import { mainWidget } from "./MainWidget";
import { fetchSnapshot, loadSnapshot, saveSnapshot, type WidgetSnapshot } from "./snapshot";

const within = <T,>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<never>((_, no) => setTimeout(() => no(new Error("timeout")), ms))]);

export const widgetTaskHandler: WidgetTaskHandler = async ({ widgetAction, renderWidget }) => {
  if (widgetAction === "WIDGET_DELETED" || widgetAction === "WIDGET_CLICK") return;
  let s: WidgetSnapshot | undefined = await loadSnapshot();
  try {
    const session = await loadSession();
    if (!session) s = undefined;
    else {
      s = await within(fetchSnapshot(session), 8000);
      await saveSnapshot(s);
    }
  } catch {
    // 読めなければ、前に保存したものを出す
  }
  renderWidget(mainWidget(s));
};
