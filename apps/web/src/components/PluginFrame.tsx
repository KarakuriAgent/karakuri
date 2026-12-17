import { useEffect, useRef } from "react";
import { pluginApiUrl } from "../lib/plugin-bridge";
import { navigate } from "../lib/router";
import { useApp } from "../lib/store";

const PROTOCOL = "karakuri:plugin:v1";
const ALLOWED_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);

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
    };
  }, [pluginId, placement, pageId, toast]);

  const encodedPath = entryPath
    .split("/")
    .map((s) => encodeURIComponent(s))
    .join("/");
  const src = `/plugin-ui/${encodeURIComponent(pluginId)}/${encodedPath}`;

  return <iframe ref={frameRef} src={src} title={title} sandbox="allow-scripts allow-forms" className={className} />;
}
