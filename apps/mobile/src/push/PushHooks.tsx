// 通知の受け取り・押したとき・開いた会話の通知を消す・最初の 1 回の問いかけ。ログインしている間だけ置く
import { useEffect } from "react";
import { Alert } from "react-native";
import * as Notifications from "expo-notifications";
import { router, usePathname } from "expo-router";
import { useApp, useClient, useVisible } from "@karakuri/client/react";
import { clearFor, enablePush, pathOf, receive, shouldAsk } from "../platform/push";

export function PushHooks() {
  const { api } = useClient();
  const { toast, report } = useApp();
  const path = usePathname();
  const visible = useVisible();

  // 表にいる間に届いたもの（裏の処理と重なっても、同じ tag なので 1 つになる）
  useEffect(() => {
    const sub = Notifications.addNotificationReceivedListener((n) => void receive(n.request.content.data ?? n.request.trigger).catch(() => {}));
    return () => sub.remove();
  }, []);

  // 通知を押したら、その会話を開く
  const last = Notifications.useLastNotificationResponse();
  useEffect(() => {
    const to = pathOf(last);
    if (to) {
      router.push(to as never);
      void Notifications.clearLastNotificationResponseAsync().catch(() => {});
    }
  }, [last]);

  useEffect(() => {
    if (visible && path) void clearFor(path).catch(() => {});
  }, [path, visible]);

  useEffect(() => {
    void shouldAsk(api).then((ask) => {
      if (!ask) return;
      Alert.alert("通知を受け取りますか", "画面を閉じていても、返信・失敗・承認待ちを知らせます。あとで設定の「一般」から変えられます。\n音声アシスタントのアプリで通知を受けているなら、こちらは要りません。", [
        { text: "受け取らない", style: "cancel" },
        { text: "受け取る", onPress: () => void enablePush(api).then(() => toast("この端末で通知を受け取ります", "success"), report) },
      ]);
    }, () => {});
  }, [api, toast, report]);

  return null;
}
