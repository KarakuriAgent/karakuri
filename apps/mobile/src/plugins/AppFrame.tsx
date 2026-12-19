// サーバーが用意した画面（MCP Apps）。Web の chat/AppFrame.tsx を移したもの。
// 中身は信用しないので、WebView の中の sandbox の iframe（Cookie も API も使えない）で動かし、
// MCP Apps のやりとり（AppBridge）は iframe と postMessage を中継して行う
import { useContext, useEffect, useRef, useState } from "react";
import { Linking, Text, useColorScheme, View } from "react-native";
import type { JSONRPCMessage, Transport } from "@modelcontextprotocol/client";
import { AppBridge, type McpUiHostContext } from "@modelcontextprotocol/ext-apps/app-bridge";
import { reveal, showArgs, type AppViewInfo } from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { Button, Checkbox, Hint, Modal, mono, Txt } from "../ui/kit";
import { useTheme } from "../ui/theme";
import { WebView, type WebViewHandle } from "./PluginFrame";
import { AppHostContext } from "../chat/host";

const MAX_HEIGHT = 900;
/** 確認を待つ数の上限。定期的に呼ぶ画面で、際限なくたまらないように */
const MAX_ASKS = 5;

/** 入力欄に足す・発言に添える文の長さの上限 */
const MAX_TEXT = 20_000;
type Content = { type: string; text?: string }[];
const textOf = (c: Content = []) => c.flatMap((x) => (x.type === "text" && x.text ? [x.text] : [])).join("\n");

type CallResult = Awaited<ReturnType<NonNullable<AppBridge["oncalltool"]>>>;

interface Ask {
  name: string;
  label: string;
  args: Record<string, unknown>;
  reasons?: string[];
  done(ok: boolean): void;
}

/** WebView の中継を MCP の Transport に見せる */
class WebViewTransport implements Transport {
  onmessage?: (m: JSONRPCMessage) => void;
  onclose?: () => void;
  onerror?: (e: Error) => void;
  constructor(private out: (m: JSONRPCMessage) => void) {}
  async start() {}
  async send(m: JSONRPCMessage) {
    this.out(m);
  }
  async close() {
    this.onclose?.();
  }
  deliver(m: JSONRPCMessage) {
    this.onmessage?.(m);
  }
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** 入れ物の画面。CSP は iframe の中身の先頭に入れる（sandbox は iframe の属性で付ける） */
function hostHtml(html: string, csp: string, dark: boolean): string {
  const policy = csp
    .split(";")
    .map((x) => x.trim())
    .filter((x) => x && !x.startsWith("sandbox") && !x.startsWith("frame-ancestors"))
    .join("; ");
  const meta = `<meta http-equiv="Content-Security-Policy" content="${esc(policy)}">`;
  const inner = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => m + meta) : meta + html;
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
<style>html,body{margin:0;background:${dark ? "#18181b" : "#fff"}}iframe{border:0;width:100%;height:100vh;display:block;color-scheme:${dark ? "dark" : "light"}}</style></head>
<body><iframe id="f" sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="${esc(inner)}"></iframe>
<script>
(function () {
  var f = document.getElementById("f");
  window.addEventListener("message", function (e) {
    if (e.source === f.contentWindow && window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify(e.data));
  });
  window.__karakuriDeliver = function (m) { f.contentWindow.postMessage(m, "*"); };
})();
</script></body></html>`;
}

export function AppFrame({ id }: { id: string }) {
  const { api } = useClient();
  const { report } = useApp();
  // 会話の画面（入力欄に足す・次の発言に添える）。Bot のパネルなど、会話の外では使えない
  const host = useContext(AppHostContext);
  const hostRef = useRef(host);
  hostRef.current = host;
  const t = useTheme();
  const scheme = useColorScheme();
  const [view, setView] = useState<AppViewInfo>();
  const [frame, setFrame] = useState<{ html: string; csp: string }>();
  const [height, setHeight] = useState(160);
  const [asks, setAsks] = useState<Ask[]>([]);
  const [trust, setTrust] = useState(false);
  const [link, setLink] = useState<{ url: URL; done(ok: boolean): void }>();
  const [busy, setBusy] = useState(false);
  const web = useRef<WebViewHandle>(null);
  const transport = useRef<WebViewTransport>(undefined);
  const bridgeRef = useRef<AppBridge>(undefined);
  /** この画面を開いている間は聞かないもの */
  const trusted = useRef(new Set<string>());
  const waiting = useRef(0);

  useEffect(() => {
    let live = true;
    api.appView(id).then((v) => live && setView(v), report);
    return () => void (live = false);
  }, [id, api, report]);

  useEffect(() => {
    if (!view) return;
    let live = true;
    setFrame(undefined);
    api.appFrame(id).then((f) => live && setFrame(f), report);
    return () => void (live = false);
  }, [view, id, api, report]);

  // 画面を読み込む前に、受け取る側を用意しておく（最初の知らせを逃さないため）
  useEffect(() => {
    if (!view || !frame) return;
    const context: McpUiHostContext = {
      theme: scheme === "dark" ? "dark" : "light",
      displayMode: "inline",
      availableDisplayModes: ["inline"],
      containerDimensions: { maxHeight: MAX_HEIGHT },
      locale: "ja-JP",
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      platform: "mobile",
      toolInfo: { tool: view.definition as never },
    };
    const tr = new WebViewTransport((m) => web.current?.injectJavaScript(`window.__karakuriDeliver && window.__karakuriDeliver(${JSON.stringify(m)});true;`));
    const bridge = new AppBridge(null, { name: "karakuri", version: "0.1.0" }, { openLinks: {}, serverTools: {}, ...(hostRef.current ? { message: { text: {} }, updateModelContext: { text: {}, structuredContent: {} } } : {}) }, { hostContext: context });
    bridge.oninitialized = () => {
      void bridge.sendToolInput({ arguments: view.args as Record<string, unknown> }).then(() => bridge.sendToolResult(view.result as never)).catch(report);
    };
    bridge.onsizechange = (s) => {
      if (typeof s.height !== "number" || !Number.isFinite(s.height)) return;
      setHeight(Math.min(MAX_HEIGHT, Math.max(40, Math.ceil(s.height))));
    };
    bridge.oncalltool = async ({ name, arguments: args = {} }) => {
      const first = await api.callAppTool(id, { name, args, ...(trusted.current.has(name) ? { confirmed: true } : {}) });
      if ("result" in first) return first.result as CallResult;
      if (waiting.current >= MAX_ASKS) return { content: [{ type: "text", text: "確認待ちが多すぎます" }], isError: true };
      waiting.current++;
      const ok = trusted.current.has(name) || (await new Promise<boolean>((done) => setAsks((cur) => [...cur, { name, args, ...first.confirm, done }])));
      waiting.current--;
      if (!ok) return { content: [{ type: "text", text: "ユーザーが拒否しました" }], isError: true };
      const r = await api.callAppTool(id, { name, args, confirmed: true });
      return ("result" in r ? r.result : { content: [], isError: true }) as CallResult;
    };
    bridge.onmessage = async ({ content }) => {
      const text = textOf(content as Content).slice(0, MAX_TEXT);
      if (!text || !hostRef.current) return { isError: true };
      hostRef.current.insert(text);
      return {};
    };
    bridge.onupdatemodelcontext = async ({ content, structuredContent }) => {
      const text = [textOf(content as Content), structuredContent ? JSON.stringify(structuredContent) : ""].filter(Boolean).join("\n").slice(0, MAX_TEXT);
      hostRef.current?.attach(id, view.title, text);
      return {};
    };
    bridge.onopenlink = async ({ url }) => {
      let u: URL | undefined;
      try {
        u = new URL(url);
      } catch {
        u = undefined;
      }
      if (u?.protocol !== "https:" && u?.protocol !== "http:") return { isError: true };
      const target = u;
      const ok = await new Promise<boolean>((done) =>
        setLink((cur) => {
          cur?.done(false);
          return { url: target, done };
        }),
      );
      return ok ? {} : { isError: true };
    };
    transport.current = tr;
    bridgeRef.current = bridge;
    void bridge.connect(tr).catch(report);
    return () => {
      transport.current = undefined;
      bridgeRef.current = undefined;
      setAsks((cur) => (cur.forEach((a) => a.done(false)), []));
      void bridge.close();
    };
    // テーマの変化は下で伝える
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, frame]);

  useEffect(() => {
    void Promise.resolve(bridgeRef.current?.sendHostContextChange({ theme: scheme === "dark" ? "dark" : "light" })).catch(() => {});
  }, [scheme]);

  const allow = async () => {
    setBusy(true);
    await api.allowApp(id).then(setView, report);
    setBusy(false);
  };
  const ask = asks[0];
  const decide = (ok: boolean) => {
    if (!ask) return;
    // 待っている間にたまった、同じ道具の分も決まる
    const decided = ok && trust ? asks.filter((a) => a.name === ask.name) : [ask];
    if (ok && trust) trusted.current.add(ask.name);
    setTrust(false);
    setAsks((cur) => cur.filter((a) => !decided.includes(a)));
    for (const a of decided) a.done(ok);
  };
  const closeLink = (ok: boolean) => {
    if (ok) void Linking.openURL(link!.url.href);
    link!.done(ok);
    setLink(undefined);
  };

  if (!view || !frame) return <Hint small>画面を読み込んでいます…</Hint>;
  return (
    <View style={{ gap: 8, marginTop: 8 }}>
      <Hint small>「{view.from}」の画面</Hint>
      {view.blocked.length > 0 && (
        <View style={{ gap: 8, borderRadius: 8, padding: 10, backgroundColor: t.tones.amber.bg }}>
          <Text style={{ fontSize: 12, color: t.tones.amber.fg }}>この画面は、次の先との通信を求めています。許すと、この画面に渡した内容が送られることがあります：{view.blocked.join("、")}</Text>
          <Button size="sm" loading={busy} onPress={() => void allow()}>
            許して読み直す
          </Button>
        </View>
      )}
      <View style={{ height, borderRadius: 8, borderWidth: 1, borderColor: t.cardBorder, overflow: "hidden" }}>
        <WebView
          key={view.blocked.join(" ")}
          ref={web}
          source={{ html: hostHtml(frame.html, frame.csp, scheme === "dark") }}
          originWhitelist={["about:*"]}
          onMessage={(e) => {
            try {
              transport.current?.deliver(JSON.parse(e.nativeEvent.data) as JSONRPCMessage);
            } catch {
              // 形の違うものは無視する
            }
          }}
          onShouldStartLoadWithRequest={(r) => r.url === "about:blank" || r.url.startsWith("about:srcdoc") || r.url.startsWith("data:")}
          setSupportMultipleWindows={false}
          javaScriptEnabled
          domStorageEnabled={false}
          thirdPartyCookiesEnabled={false}
          nestedScrollEnabled
          style={{ backgroundColor: "transparent" }}
        />
      </View>
      {ask && (
        <Modal
          open
          onClose={() => decide(false)}
          title="画面からの操作"
          footer={
            <>
              <Button onPress={() => decide(false)}>拒否</Button>
              <Button variant="primary" onPress={() => decide(true)}>
                許可
              </Button>
            </>
          }
        >
          <Txt>
            「{view.from}」の画面が、<Text style={{ fontWeight: "600" }}>{reveal(ask.label)}</Text>（{reveal(ask.name)}）を実行しようとしています。
          </Txt>
          {ask.reasons?.map((r) => (
            <Text key={r} style={{ fontSize: 14, color: t.warn }}>
              {r}
            </Text>
          ))}
          <Text selectable style={{ fontFamily: mono, fontSize: 12, color: t.text, backgroundColor: t.side, borderRadius: 8, padding: 10 }}>
            {showArgs(ask.args)}
          </Text>
          <Checkbox label="この画面を開いている間は、この道具を確認しない" checked={trust} onChange={setTrust} />
        </Modal>
      )}
      {link && (
        <Modal
          open
          onClose={() => closeLink(false)}
          title="リンクを開きますか？"
          footer={
            <>
              <Button onPress={() => closeLink(false)}>やめる</Button>
              <Button variant="primary" onPress={() => closeLink(true)}>
                開く
              </Button>
            </>
          }
        >
          <Txt style={{ fontSize: 18, fontWeight: "500" }}>{link.url.host}</Txt>
          <Hint small>{link.url.href}</Hint>
        </Modal>
      )}
    </View>
  );
}
