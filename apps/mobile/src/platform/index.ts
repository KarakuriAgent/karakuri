// アプリの ClientPlatform。端末の機能には、ここ（platform/）からだけ触る
import { fetch as expoFetch } from "expo/fetch";
import { router } from "expo-router";
import { createClient, type Client, type ClientPlatform } from "@karakuri/client";
import type { Session } from "../session";
import { mobileNetwork, mobilePresence } from "./presence";
import { storage } from "./storage";
import { showToast } from "./toast";

/** ログインしたサーバーとトークンで、クライアントを作る。unauthorized は、トークンが使えなくなったとき */
export function createMobileClient(session: Session, unauthorized: () => void): Client {
  const platform: ClientPlatform = {
    http: {
      baseUrl: session.server,
      credentials: "omit",
      // expo/fetch は、応答の本文を読みながら受け取れる（SSE に要る）
      fetch: (url, init) => expoFetch(url, init as Parameters<typeof expoFetch>[1]) as unknown as Promise<Response>,
    },
    auth: {
      headers: () => ({ authorization: `Bearer ${session.token}` }),
      unauthorized,
    },
    storage,
    presence: mobilePresence,
    network: mobileNetwork,
    // 通知は段階 1 の 4 で足す
    push: { refresh: async () => undefined },
    navigate: (path) => router.push(path as never),
    toast: showToast,
  };
  return createClient(platform);
}
