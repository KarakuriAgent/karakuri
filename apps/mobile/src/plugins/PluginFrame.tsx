// プラグインの画面（HTML）。Web の components/PluginFrame.tsx と同じブリッジ（@karakuri/client の createPluginBridge）を、
// iframe の代わりに WebView でつなぐ。WebView には、サーバーの入れ物の画面（/plugin-ui-host）を開き、
// その中の sandbox の iframe でプラグインの画面を動かす（docs/mobile-app.md 5 章）
import { useEffect, useMemo, useRef, useState, type ComponentType, type Ref } from "react";
import { ActivityIndicator, Linking, useColorScheme, View } from "react-native";
import { WebView as RNWebView, type WebViewMessageEvent } from "react-native-webview";
import type { WebViewProps } from "react-native-webview/lib/WebView";
import { router } from "expo-router";
import { fetch as expoFetch } from "expo/fetch";
import { createPluginBridge, type BridgeSocket } from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { Hint } from "../ui/kit";
import { useTheme } from "../ui/theme";
import { fromBase64, toBase64 } from "../push/payload";

/** 型では ref を取れないことになっているが、実際は injectJavaScript を持つ ref を返す */
export type WebViewHandle = { injectJavaScript(script: string): void; reload(): void };
export const WebView = RNWebView as unknown as ComponentType<WebViewProps & { ref?: Ref<WebViewHandle> }>;

/** ArrayBuffer は JSON に載らないので、入れ物の画面との間では base64 にする */
function encodeForHost(m: Record<string, unknown>): Record<string, unknown> {
  const d = m.data;
  if (d instanceof ArrayBuffer) return { ...m, data: { __b64: toBase64(new Uint8Array(d)) } };
  return m;
}

function decodeFromHost(m: unknown): unknown {
  const p = (m as { params?: Record<string, unknown> } | undefined)?.params;
  const d = p?.data as { __b64?: unknown } | undefined;
  if (p && d && typeof d === "object" && typeof d.__b64 === "string") {
    const bytes = fromBase64(d.__b64);
    return { ...(m as object), params: { ...p, data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) } };
  }
  return m;
}

export function PluginFrame({ pluginId, entryPath, placement, pageId }: { pluginId: string; entryPath: string; title: string; placement: "sidebar" | "settings"; pageId?: string }) {
  const client = useClient();
  const { api } = client;
  const { bots, toast, report } = useApp();
  const t = useTheme();
  const scheme = useColorScheme();
  const web = useRef<WebViewHandle>(null);
  const [url, setUrl] = useState<string>();
  const [error, setError] = useState<string>();
  const botsRef = useRef(bots);
  botsRef.current = bots;
  const origin = new URL(client.platform.http.baseUrl).origin;
  // WebSocket を開く口は同期なので、Bearer は先に読んでおく
  const auth = useRef<Record<string, string>>({});
  useEffect(() => void Promise.resolve(client.platform.auth.headers()).then((h) => (auth.current = h)), [client]);

  // 開くたびに券をもらう（1 回・1 分だけ使える）
  useEffect(() => {
    let live = true;
    setUrl(undefined);
    api.pluginUiTicket(pluginId, entryPath).then(
      (r) => live && setUrl(origin + r.url),
      (e) => {
        if (live) setError(e instanceof Error ? e.message : String(e));
        report(e);
      },
    );
    return () => void (live = false);
  }, [api, pluginId, entryPath, origin, report]);

  const bridge = useMemo(
    () =>
      createPluginBridge({
        pluginId,
        placement,
        ...(pageId ? { pageId } : {}),
        origin,
        theme: () => (scheme === "dark" ? "dark" : "light"),
        bots: () => botsRef.current,
        navigate: (path) => router.push(path as never),
        toast,
        post: (m) => web.current?.injectJavaScript(`window.__karakuriDeliver && window.__karakuriDeliver(${JSON.stringify(encodeForHost(m))});true;`),
        request: async (path, init) => {
          // 画面が送ったヘッダーより、アプリの Bearer を優先する
          const auth = await client.platform.auth.headers();
          return expoFetch(origin + path, { method: init.method, headers: { ...init.headers, ...auth }, ...(init.body !== undefined ? { body: init.body } : {}) }) as never;
        },
        // React Native の WebSocket は、3 つ目の引数でヘッダーを付けられる
        openSocket: (u, protocols) => new (WebSocket as unknown as new (url: string, protocols: string[], options: { headers: Record<string, string> }) => BridgeSocket)(u, protocols, { headers: auth.current }),
        uploads: api,
      }),
    // テーマは themeChanged で伝える
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pluginId, placement, pageId, origin, toast, client, api],
  );

  useEffect(() => () => bridge.closeAllSockets(), [bridge]);
  useEffect(() => bridge.themeChanged(scheme === "dark" ? "dark" : "light"), [bridge, scheme]);

  const onMessage = (e: WebViewMessageEvent) => {
    let msg: unknown;
    try {
      msg = JSON.parse(e.nativeEvent.data);
    } catch {
      return;
    }
    if ((msg as { __host?: string }).__host === "load") return bridge.closeAllSockets();
    void bridge.handle(decodeFromHost(msg));
  };

  if (error) return <Hint style={{ padding: 16 }}>この画面を開けませんでした：{error}</Hint>;
  if (!url) return <ActivityIndicator style={{ flex: 1 }} />;
  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <WebView
        ref={web}
        source={{ uri: url }}
        originWhitelist={[origin]}
        onMessage={onMessage}
        // サーバーの画面だけを開く。ほかのページへ移ろうとしたら止めて、外のブラウザに任せる
        onShouldStartLoadWithRequest={(r) => {
          if (r.url.startsWith(`${origin}/plugin-ui`) || r.url === "about:blank" || r.url.startsWith("about:srcdoc")) return true;
          if (r.isTopFrame !== false && /^https?:/.test(r.url)) void Linking.openURL(r.url);
          return false;
        }}
        setSupportMultipleWindows={false}
        javaScriptEnabled
        domStorageEnabled={false}
        thirdPartyCookiesEnabled={false}
        sharedCookiesEnabled={false}
        style={{ flex: 1, backgroundColor: "transparent" }}
        startInLoadingState
        renderLoading={() => <ActivityIndicator style={{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0 }} />}
      />
    </View>
  );
}
