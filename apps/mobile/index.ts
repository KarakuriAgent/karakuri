// アプリの入口。通知を裏で受け取る処理は、画面より前に登録しておく（閉じているときは画面を作らずに動くため）
import { definePushTask } from "./src/platform/push";

definePushTask();

// eslint-disable-next-line import/first
import "expo-router/entry";
