// 共有メニューから届いたら、送る画面を開く。ログインしている間だけ置く
import { useEffect } from "react";
import { router, usePathname } from "expo-router";
import { useShareIntentContext } from "expo-share-intent";

export function ShareWatcher() {
  const { hasShareIntent } = useShareIntentContext();
  const path = usePathname();
  useEffect(() => {
    if (hasShareIntent && path !== "/share") router.push("/share");
  }, [hasShareIntent, path]);
  return null;
}
