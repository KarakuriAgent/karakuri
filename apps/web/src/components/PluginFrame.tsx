import { useEffect, useRef } from "react";
import { pluginApiUrl, pluginWsUrl } from "../lib/plugin-bridge";
import { navigate } from "../lib/router";
import { useApp } from "../lib/store";

const PROTOCOL = "karakuri:plugin:v1";
const ALLOWED_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const SOCKET_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const PROTOCOL_TOKEN_RE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
/** 1 つの画面が同時に開ける WebSocket の数 */
const MAX_SOCKETS = 8;

const currentTheme = (): "light" | "dark" => (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");

function safeInternalNavPath(path: unknown): string | undefined {
  if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//")) return undefined;
  if (/[\r\n]/.test(path)) return undefined;
  return path;
}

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
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const sendTheme = () => {
      frameRef.current?.contentWindow?.postMessage({ protocol: PROTOCOL, event: "theme.changed", theme: mq.matches ? "dark" : "light" }, "*");
    };
    mq.addEventListener("change", sendTheme);

    // プラグイン画面の代わりに開いた WebSocket（iframe は Cookie を持てないので、親が開いて中身だけ渡す）
    const sockets = new Map<string, WebSocket>();
    const closeAllSockets = () => {
      for (const ws of sockets.values()) {
        ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
        ws.close();
      }
      sockets.clear();
    };
    // iframe が読み込み直されたら、前のページが開いた接続は使われないので閉じる
    const frame = frameRef.current;
    frame?.addEventListener("load", closeAllSockets);

    const onMessage = async (e: MessageEvent) => {
      const win = frameRef.current?.contentWindow;
      if (!win || e.source !== win) return;
      const msg = e.data as { protocol?: string; id?: string; method?: string; params?: Record<string, unknown> } | undefined;
      if (!msg || typeof msg !== "object" || msg.protocol !== PROTOCOL || typeof msg.id !== "string" || typeof msg.method !== "string") return;

      const reply = (payload: { ok: true; result?: unknown } | { ok: false; error: string }) => {
        win.postMessage({ protocol: PROTOCOL, id: msg.id, ...payload }, "*");
      };

      try {
        switch (msg.method) {
          case "host.getContext": {
            reply({ ok: true, result: { pluginId, theme: currentTheme(), placement, ...(pageId ? { pageId } : {}) } });
            return;
          }
          case "host.listBots": {
            reply({
              ok: true,
              result: botsRef.current.map((b) => ({ id: b.id, name: b.name, ...(b.groupId ? { groupId: b.groupId } : {}) })),
            });
            return;
          }
          case "host.navigate": {
            const p = safeInternalNavPath(msg.params?.path);
            if (!p) throw new Error("移動先のパスが不正です");
            navigate(p);
            reply({ ok: true });
            return;
          }
          case "host.notify": {
            const text = typeof msg.params?.message === "string" ? msg.params.message.slice(0, 300) : "";
            const kind = msg.params?.kind === "success" || msg.params?.kind === "error" ? msg.params.kind : "info";
            if (text) toast(text, kind);
            reply({ ok: true });
            return;
          }
          case "api.request": {
            const method = typeof msg.params?.method === "string" ? msg.params.method.toUpperCase() : "GET";
            if (!ALLOWED_METHODS.has(method)) throw new Error(`許可されていない HTTP メソッドです: ${method}`);
            const target = pluginApiUrl(pluginId, msg.params?.path);
            if (!target) throw new Error("API パスが不正です");
            const headers: Record<string, string> = {};
            if (msg.params?.headers && typeof msg.params.headers === "object") {
              for (const [k, v] of Object.entries(msg.params.headers as Record<string, unknown>)) {
                if (typeof v === "string" && !/^cookie$|^host$|^origin$/i.test(k)) headers[k] = v;
              }
            }
            const hasBody = msg.params?.body !== undefined && method !== "GET";
            if (hasBody && !Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) {
              headers["content-type"] = "application/json";
            }
            const res = await fetch(target, {
              method,
              credentials: "same-origin",
              headers,
              body: hasBody ? (typeof msg.params?.body === "string" ? msg.params.body : JSON.stringify(msg.params?.body)) : undefined,
            });
            const ct = res.headers.get("content-type") ?? "";
            const body = res.status === 204 ? null : ct.includes("application/json") ? await res.json().catch(() => null) : await res.text();
            reply({ ok: true, result: { ok: res.ok, status: res.status, body } });
            return;
          }
          case "ws.open": {
            const socketId = msg.params?.socketId;
            if (typeof socketId !== "string" || !SOCKET_ID_RE.test(socketId)) throw new Error("socketId が不正です");
            if (sockets.has(socketId)) throw new Error("同じ socketId の接続が開いています");
            if (sockets.size >= MAX_SOCKETS) throw new Error(`同時に開ける WebSocket は ${MAX_SOCKETS} 本までです`);
            const url = pluginWsUrl(pluginId, msg.params?.path);
            if (!url) throw new Error("WebSocket のパスが不正です");
            const rawProtocols = msg.params?.protocols;
            const protocols = Array.isArray(rawProtocols) ? rawProtocols.filter((p): p is string => typeof p === "string" && PROTOCOL_TOKEN_RE.test(p)) : [];
            const ws = new WebSocket(url, protocols);
            ws.binaryType = "arraybuffer";
            sockets.set(socketId, ws);
            const emit = (payload: Record<string, unknown>, transfer: Transferable[] = []) => {
              win.postMessage({ protocol: PROTOCOL, socketId, ...payload }, "*", transfer);
            };
            ws.onopen = () => emit({ event: "ws.open", protocolName: ws.protocol });
            ws.onmessage = (ev) => {
              if (typeof ev.data === "string") emit({ event: "ws.message", data: ev.data });
              else if (ev.data instanceof ArrayBuffer) emit({ event: "ws.message", data: ev.data }, [ev.data]);
            };
            ws.onerror = () => emit({ event: "ws.error" });
            ws.onclose = (ev) => {
              if (sockets.get(socketId) === ws) sockets.delete(socketId);
              emit({ event: "ws.close", code: ev.code, reason: ev.reason, wasClean: ev.wasClean });
            };
            reply({ ok: true });
            return;
          }
          case "ws.send": {
            const ws = typeof msg.params?.socketId === "string" ? sockets.get(msg.params.socketId) : undefined;
            if (!ws) throw new Error("WebSocket が開いていません");
            if (ws.readyState !== WebSocket.OPEN) throw new Error("WebSocket がまだつながっていません");
            const data = msg.params?.data;
            if (typeof data === "string" || data instanceof ArrayBuffer) ws.send(data);
            else if (ArrayBuffer.isView(data)) ws.send(data as ArrayBufferView<ArrayBuffer>);
            else throw new Error("送れるのは文字列か ArrayBuffer です");
            reply({ ok: true });
            return;
          }
          case "ws.close": {
            const id = msg.params?.socketId;
            const ws = typeof id === "string" ? sockets.get(id) : undefined;
            if (ws) {
              const code = msg.params?.code;
              const reason = typeof msg.params?.reason === "string" ? msg.params.reason.slice(0, 40) : undefined;
              if (typeof code === "number" && (code === 1000 || (code >= 3000 && code <= 4999))) ws.close(code, reason);
              else ws.close();
            }
            reply({ ok: true });
            return;
          }
          default:
            reply({ ok: false, error: `未対応のメソッドです: ${msg.method}` });
        }
      } catch (err) {
        reply({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    };

    window.addEventListener("message", onMessage);
    return () => {
      mq.removeEventListener("change", sendTheme);
      window.removeEventListener("message", onMessage);
      frame?.removeEventListener("load", closeAllSockets);
      closeAllSockets();
    };
  }, [pluginId, placement, pageId, toast]);

  const encodedPath = entryPath
    .split("/")
    .map((s) => encodeURIComponent(s))
    .join("/");
  const src = `/plugin-ui/${encodeURIComponent(pluginId)}/${encodedPath}`;

  return <iframe ref={frameRef} src={src} title={title} sandbox="allow-scripts allow-forms" className={className} />;
}
