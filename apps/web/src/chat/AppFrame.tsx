// サーバーが用意した画面（MCP Apps）。中身は信用しないので、Cookie も API も使えない iframe で動かす
import { useContext, useEffect, useRef, useState } from "react";
import { AppBridge, PostMessageTransport, type McpUiHostContext } from "@modelcontextprotocol/ext-apps/app-bridge";
import { api, type AppViewInfo } from "../lib/api";
import { useApp } from "../lib/store";
import { Button, Checkbox, Modal } from "../components/ui";
import { AppHostContext } from "./appContext";
import { reveal, showArgs } from "@karakuri/client";

const MAX_HEIGHT = 900;
const MAX_TEXT = 20_000;
/** 確認を待つ数の上限。定期的に呼ぶ画面で、際限なくたまらないように */
const MAX_ASKS = 5;
const dark = () => matchMedia("(prefers-color-scheme: dark)");

type CallResult = Awaited<ReturnType<NonNullable<AppBridge["oncalltool"]>>>;
type Content = { type: string; text?: string }[];
const textOf = (c: Content = []) => c.flatMap((x) => (x.type === "text" && x.text ? [x.text] : [])).join("\n");

interface Ask {
  name: string;
  label: string;
  args: Record<string, unknown>;
  reasons?: string[];
  done(ok: boolean): void;
}

export default function AppFrame({ id }: { id: string }) {
  const { report } = useApp();
  const host = useContext(AppHostContext);
  const [view, setView] = useState<AppViewInfo>();
  const [height, setHeight] = useState(160);
  const [asks, setAsks] = useState<Ask[]>([]);
  const [trust, setTrust] = useState(false);
  const [link, setLink] = useState<{ url: URL; done(ok: boolean): void }>();
  const [busy, setBusy] = useState(false);
  const [theme, setTheme] = useState<"dark" | "light">(dark().matches ? "dark" : "light");
  const frame = useRef<HTMLIFrameElement>(null);
  /** この画面を開いている間は聞かないもの */
  const trusted = useRef(new Set<string>());
  const waiting = useRef(0);
  const hostRef = useRef(host);
  hostRef.current = host;

  useEffect(() => {
    let live = true;
    api.appView(id).then((v) => live && setView(v), report);
    return () => void (live = false);
  }, [id]);

  useEffect(() => {
    const el = frame.current;
    if (!el || !view) return;
    const context: McpUiHostContext = {
      theme,
      displayMode: "inline",
      availableDisplayModes: ["inline"],
      containerDimensions: { width: el.clientWidth, maxHeight: MAX_HEIGHT },
      locale: navigator.language,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      platform: "web",
      toolInfo: { tool: view.definition as never },
    };
    const bridge = new AppBridge(null, { name: "karakuri", version: "0.1.0" }, { openLinks: {}, serverTools: {}, message: { text: {} }, updateModelContext: { text: {}, structuredContent: {} } }, { hostContext: context });

    bridge.oninitialized = () => {
      void bridge.sendToolInput({ arguments: view.args as Record<string, unknown> }).then(() => bridge.sendToolResult(view.result as never)).catch(report);
    };
    bridge.onsizechange = (s) => {
      if (typeof s.height !== "number" || !Number.isFinite(s.height)) return;
      setHeight(Math.min(MAX_HEIGHT, Math.max(40, Math.ceil(s.height))));
      requestAnimationFrame(() => hostRef.current?.resized());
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
      const u = URL.canParse(url) ? new URL(url) : undefined;
      if (u?.protocol !== "https:" && u?.protocol !== "http:") return { isError: true };
      const ok = await new Promise<boolean>((done) =>
        setLink((cur) => {
          cur?.done(false);
          return { url: u, done };
        }),
      );
      return ok ? {} : { isError: true };
    };

    const query = dark();
    const onTheme = () => {
      const now = query.matches ? "dark" : "light";
      setTheme(now);
      void bridge.sendHostContextChange({ theme: now });
    };
    query.addEventListener("change", onTheme);
    const win = el.contentWindow!;
    let live = true;
    // 先に聞き始めてから読み込む。最初の知らせを逃さないため
    void bridge.connect(new PostMessageTransport(win, win)).then(() => live && (el.src = `/v1/apps/${encodeURIComponent(id)}/frame`), report);
    return () => {
      live = false;
      query.removeEventListener("change", onTheme);
      setAsks((cur) => (cur.forEach((a) => a.done(false)), []));
      void bridge.close();
    };
  }, [view]);

  useEffect(() => () => hostRef.current?.attach(id, "", ""), [id]);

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
    if (ok) window.open(link!.url.href, "_blank", "noopener,noreferrer");
    link!.done(ok);
    setLink(undefined);
  };

  if (!view) return <p className="text-xs text-zinc-500">画面を読み込んでいます…</p>;
  return (
    <div className="mt-2 space-y-2">
      <p className="text-xs text-zinc-500">「{view.from}」の画面</p>
      {view.blocked.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">この画面は、次の先との通信を求めています。許すと、この画面に渡した内容が送られることがあります：{view.blocked.join("、")}</span>
          <Button size="sm" loading={busy} onClick={() => void allow()}>
            許して読み直す
          </Button>
        </div>
      )}
      <iframe
        key={view.blocked.join(" ")}
        ref={frame}
        title={view.title}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        // 暗い表示に対応していないものは、ブラウザが白い地を敷くので読める
        style={{ height, colorScheme: theme }}
        className="block w-full rounded-lg border border-zinc-200 bg-white dark:border-zinc-700 dark:bg-zinc-900"
      />
      {ask && (
        <Modal
          open
          onClose={() => decide(false)}
          title="画面からの操作"
          footer={
            <>
              <Button onClick={() => decide(false)}>拒否</Button>
              <Button variant="primary" onClick={() => decide(true)}>
                許可
              </Button>
            </>
          }
        >
          <p className="text-sm">
            「{view.from}」の画面が、<span className="font-medium">{reveal(ask.label)}</span>（<code className="text-xs">{reveal(ask.name)}</code>）を実行しようとしています。
          </p>
          {ask.reasons?.map((r) => (
            <p key={r} className="text-sm text-amber-700 dark:text-amber-400">
              {r}
            </p>
          ))}
          <pre className="max-h-80 overflow-auto rounded-lg bg-zinc-50 p-3 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere] dark:bg-zinc-950">{showArgs(ask.args)}</pre>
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
              <Button onClick={() => closeLink(false)}>やめる</Button>
              <Button variant="primary" onClick={() => closeLink(true)}>
                開く
              </Button>
            </>
          }
        >
          <p className="text-lg font-medium [overflow-wrap:anywhere]">{link.url.host}</p>
          <p className="text-xs text-zinc-500 [overflow-wrap:anywhere]">{link.url.href}</p>
        </Modal>
      )}
    </div>
  );
}
