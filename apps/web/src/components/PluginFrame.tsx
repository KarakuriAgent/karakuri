import { useEffect, useRef } from "react";
import { createPluginBridge, type BridgeSocket } from "@karakuri/client";
import { navigate } from "../lib/router";
import { useApp } from "../lib/store";
import { api } from "../lib/api";

const currentTheme = (): "light" | "dark" => (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");

export function PluginFrame({
  pluginId,
  entryPath,
  title,
  placement,
  pageId,
  className = "h-full w-full border-0",
}: {
  pluginId: string;
  entryPath: string;
  title: string;
  placement: "sidebar" | "settings";
  pageId?: string;
  className?: string;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const { bots, toast } = useApp();
  const botsRef = useRef(bots);
  botsRef.current = bots;

  useEffect(() => {
    const target = () => frameRef.current?.contentWindow;
    // WebSocket は、iframe が Cookie を持てないので、親が開いて中身だけ渡す
    const bridge = createPluginBridge({
      pluginId,
      placement,
      ...(pageId ? { pageId } : {}),
      origin: window.location.origin,
      theme: currentTheme,
      bots: () => botsRef.current,
      navigate,
      toast,
      post: (m, transfer = []) => target()?.postMessage(m, "*", transfer),
      request: (path, init) => fetch(path, { ...init, credentials: "same-origin" }),
      openSocket: (url, protocols) => new WebSocket(url, protocols) as unknown as BridgeSocket,
      uploads: api,
    });

    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const sendTheme = () => bridge.themeChanged(mq.matches ? "dark" : "light");
    mq.addEventListener("change", sendTheme);
    // iframe が読み込み直されたら、前のページが開いた接続は使われないので閉じる
    const frame = frameRef.current;
    frame?.addEventListener("load", bridge.closeAllSockets);

    const onMessage = (e: MessageEvent) => {
      const win = target();
      if (!win || e.source !== win) return;
      void bridge.handle(e.data);
    };

    window.addEventListener("message", onMessage);
    return () => {
      mq.removeEventListener("change", sendTheme);
      window.removeEventListener("message", onMessage);
      frame?.removeEventListener("load", bridge.closeAllSockets);
      bridge.closeAllSockets();
    };
  }, [pluginId, placement, pageId, toast]);

  const encodedPath = entryPath
    .split("/")
    .map((s) => encodeURIComponent(s))
    .join("/");
  const src = `/plugin-ui/${encodeURIComponent(pluginId)}/${encodedPath}`;

  return <iframe ref={frameRef} src={src} title={title} sandbox="allow-scripts allow-forms" className={className} />;
}
