// アプリの ClientPlatform。端末の機能には、ここ（platform/）からだけ触る
import { fetch as expoFetch } from "expo/fetch";
import { router } from "expo-router";
import { createApi, createClient, type Api, type Client, type ClientPlatform } from "@karakuri/client";
import type { Session } from "../session";
import { createCache } from "./cache";
import { mobileNetwork, mobilePresence } from "./presence";
import { refreshPush } from "./push";
import { storage } from "./storage";
import { showToast } from "./toast";

/** ログインしたサーバーとトークンで、クライアントを作る。unauthorized は、トークンが使えなくなったとき */
export function createMobileClient(session: Session, unauthorized: () => void): Client {
  let api: Api | undefined;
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
    cache: createCache(session.server),
    presence: mobilePresence,
    network: mobileNetwork,
    push: { refresh: async () => (api ? refreshPush(api) : undefined) },
    navigate: (path) => router.push(path as never),
    toast: showToast,
  };
  api = createApi(platform);
  return createClient(platform, api);
}
