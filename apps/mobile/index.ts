// アプリの入口。通知を裏で受け取る処理は、画面より前に登録しておく（閉じているときは画面を作らずに動くため）
import { Platform } from "react-native";
import { registerWidgetTaskHandler } from "react-native-android-widget";
import { definePushTask } from "./src/platform/push";
import { widgetTaskHandler } from "./src/widget/handler";

definePushTask();
// ホーム画面のウィジェットも、アプリが閉じているときに描き直す
if (Platform.OS === "android") registerWidgetTaskHandler(widgetTaskHandler);

// eslint-disable-next-line import/first
import "expo-router/entry";
