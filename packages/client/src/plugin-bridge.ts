// プラグインの画面（HTML）と、それを開いた親（Web の iframe・アプリの WebView）との決まり（docs/plugins.md）。
// 中身の判断はここに集め、Web とアプリは「受け取る口・送る口・HTTP・WebSocket」だけを渡す

import type { UploadInfo } from "./api";
import { UPLOAD_CHUNK_BYTES } from "./uploads";

export const PLUGIN_PROTOCOL = "karakuri:plugin:v1";
const ALLOWED_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const SOCKET_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const PROTOCOL_TOKEN_RE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
/** 1 つの画面が同時に開ける WebSocket の数 */
export const MAX_PLUGIN_SOCKETS = 8;

/**
 * プラグイン自身の API（/v1/plugins/:id/api/*）のパスにする。収まらなければ undefined。
 * 文字列のまま確かめると %2e%2e や \ が URL の正規化で .. になって抜けるので、組み立てた後の URL で確かめる
 */
export function pluginApiUrl(pluginId: string, path: unknown, origin: string): string | undefined {
  return pluginScopedPath(pluginId, "api", path, origin);
}

/** プラグイン自身の WebSocket 中継（/v1/plugins/:id/ws/*）の ws(s):// URL にする。収まらなければ undefined */
export function pluginWsUrl(pluginId: string, path: unknown, origin: string): string | undefined {
  const scoped = pluginScopedPath(pluginId, "ws", path, origin);
  if (!scoped) return undefined;
  const url = new URL(scoped, origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

function pluginScopedPath(pluginId: string, kind: "api" | "ws", path: unknown, origin: string): string | undefined {
  if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//") || /[\\\r\n]|%2f|%5c/i.test(path)) return undefined;
  const base = `/v1/plugins/${encodeURIComponent(pluginId)}/${kind}`;
  let url: URL;
  try {
    url = new URL(base + path, origin);
  } catch {
    return undefined;
  }
  if (url.origin !== origin || (url.pathname !== base && !url.pathname.startsWith(`${base}/`))) return undefined;
  return url.pathname + url.search;
}

export function safeInternalNavPath(path: unknown): string | undefined {
  if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//")) return undefined;
  if (/[\r\n]/.test(path)) return undefined;
  return path;
}

/** WebSocket のうち、使うところだけ（ブラウザと React Native の両方にある） */
export interface BridgeSocket {
  readonly readyState: number;
  readonly protocol: string;
  binaryType: string;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onclose: ((ev: { code: number; reason: string; wasClean?: boolean }) => void) | null;
  send(data: string | ArrayBuffer | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
}

export interface PluginBridgeHost {
  pluginId: string;
  placement: "sidebar" | "settings";
  pageId?: string;
  /** API と WebSocket の URL を組み立てる基準（サーバーのオリジン） */
  origin: string;
  theme(): "light" | "dark";
  bots(): { id: string; name: string; groupId?: string }[];
  navigate(path: string): void;
  toast(text: string, kind: "info" | "success" | "error"): void;
  /** 画面へ送る。ArrayBuffer は transfer に入れて渡してよい */
  post(message: Record<string, unknown>, transfer?: ArrayBuffer[]): void;
  /** プラグインの API を呼ぶ。認証（Cookie か Bearer）は呼ぶ側が付ける */
  request(path: string, init: { method: string; headers: Record<string, string>; body?: string }): Promise<{ ok: boolean; status: number; headers: { get(name: string): string | null }; json(): Promise<unknown>; text(): Promise<string> }>;
  openSocket(url: string, protocols: string[]): BridgeSocket;
  /** ファイルの受け取り口（api.beginUpload / api.appendUpload）。送り先は、いつもこのプラグインにする */
  uploads: {
    beginUpload(o: { name: string; size: number; mimeType: string; plugin: string }, chunk: Uint8Array<ArrayBuffer>): Promise<UploadInfo>;
    appendUpload(id: string, offset: number, chunk: Uint8Array<ArrayBuffer>, plugin: string): Promise<UploadInfo>;
  };
}

type Message = { protocol?: string; id?: string; method?: string; params?: Record<string, unknown> };

/** 画面から届いたものを処理する口と、閉じるときの後片付け */
export function createPluginBridge(h: PluginBridgeHost) {
  const sockets = new Map<string, BridgeSocket>();

  const closeAllSockets = () => {
    for (const ws of sockets.values()) {
      ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
      ws.close();
    }
    sockets.clear();
  };

  const handle = async (raw: unknown): Promise<void> => {
    const msg = raw as Message | undefined;
    if (!msg || typeof msg !== "object" || msg.protocol !== PLUGIN_PROTOCOL || typeof msg.id !== "string" || typeof msg.method !== "string") return;
    const reply = (payload: { ok: true; result?: unknown } | { ok: false; error: string }) => h.post({ protocol: PLUGIN_PROTOCOL, id: msg.id, ...payload });
    const p = msg.params;

    try {
      switch (msg.method) {
        case "host.getContext":
          return reply({ ok: true, result: { pluginId: h.pluginId, theme: h.theme(), placement: h.placement, ...(h.pageId ? { pageId: h.pageId } : {}) } });
        case "host.listBots":
          return reply({ ok: true, result: h.bots().map((b) => ({ id: b.id, name: b.name, ...(b.groupId ? { groupId: b.groupId } : {}) })) });
        case "host.navigate": {
          const path = safeInternalNavPath(p?.path);
          if (!path) throw new Error("移動先のパスが不正です");
          h.navigate(path);
          return reply({ ok: true });
        }
        case "host.notify": {
          const text = typeof p?.message === "string" ? p.message.slice(0, 300) : "";
          const kind = p?.kind === "success" || p?.kind === "error" ? p.kind : "info";
          if (text) h.toast(text, kind);
          return reply({ ok: true });
        }
        case "api.request": {
          const method = typeof p?.method === "string" ? p.method.toUpperCase() : "GET";
          if (!ALLOWED_METHODS.has(method)) throw new Error(`許可されていない HTTP メソッドです: ${method}`);
          const target = pluginApiUrl(h.pluginId, p?.path, h.origin);
          if (!target) throw new Error("API パスが不正です");
          const headers: Record<string, string> = {};
          if (p?.headers && typeof p.headers === "object") {
            for (const [k, v] of Object.entries(p.headers as Record<string, unknown>)) {
              if (typeof v === "string" && !/^cookie$|^host$|^origin$|^authorization$/i.test(k)) headers[k] = v;
            }
          }
          const hasBody = p?.body !== undefined && method !== "GET";
          if (hasBody && !Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) headers["content-type"] = "application/json";
          const res = await h.request(target, { method, headers, ...(hasBody ? { body: typeof p?.body === "string" ? p.body : JSON.stringify(p?.body) } : {}) });
          const ct = res.headers.get("content-type") ?? "";
          const body = res.status === 204 ? null : ct.includes("application/json") ? await res.json().catch(() => null) : await res.text();
          return reply({ ok: true, result: { ok: res.ok, status: res.status, body } });
        }
        // 画面からのファイル。分け方は画面側（plugin-sdk の bridge.uploads.upload）が決め、ここは 1 つずつ本体へ渡す
        case "uploads.begin":
        case "uploads.append": {
          const data = p?.data;
          if (!(data instanceof ArrayBuffer)) throw new Error("data は ArrayBuffer にしてください");
          if (data.byteLength > UPLOAD_CHUNK_BYTES) throw new Error(`1 回に送れるのは ${UPLOAD_CHUNK_BYTES / 1024 / 1024} MB までです`);
          const chunk = new Uint8Array(data);
          let info: UploadInfo;
          if (msg.method === "uploads.begin") {
            if (typeof p?.name !== "string" || typeof p?.size !== "number") throw new Error("name と size を指定してください");
            info = await h.uploads.beginUpload({ name: p.name, size: p.size, mimeType: typeof p.mimeType === "string" ? p.mimeType : "", plugin: h.pluginId }, chunk);
          } else {
            if (typeof p?.id !== "string" || typeof p?.offset !== "number") throw new Error("id と offset を指定してください");
            info = await h.uploads.appendUpload(p.id, p.offset, chunk, h.pluginId);
          }
          return reply({ ok: true, result: info });
        }
        case "ws.open": {
          const socketId = p?.socketId;
          if (typeof socketId !== "string" || !SOCKET_ID_RE.test(socketId)) throw new Error("socketId が不正です");
          if (sockets.has(socketId)) throw new Error("同じ socketId の接続が開いています");
          if (sockets.size >= MAX_PLUGIN_SOCKETS) throw new Error(`同時に開ける WebSocket は ${MAX_PLUGIN_SOCKETS} 本までです`);
          const url = pluginWsUrl(h.pluginId, p?.path, h.origin);
          if (!url) throw new Error("WebSocket のパスが不正です");
          const raw = p?.protocols;
          const protocols = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string" && PROTOCOL_TOKEN_RE.test(x)) : [];
          const ws = h.openSocket(url, protocols);
          ws.binaryType = "arraybuffer";
          sockets.set(socketId, ws);
          const emit = (payload: Record<string, unknown>, transfer: ArrayBuffer[] = []) => h.post({ protocol: PLUGIN_PROTOCOL, socketId, ...payload }, transfer);
          ws.onopen = () => emit({ event: "ws.open", protocolName: ws.protocol });
          ws.onmessage = (ev) => {
            if (typeof ev.data === "string") emit({ event: "ws.message", data: ev.data });
            else if (ev.data instanceof ArrayBuffer) emit({ event: "ws.message", data: ev.data }, [ev.data]);
          };
          ws.onerror = () => emit({ event: "ws.error" });
          ws.onclose = (ev) => {
            if (sockets.get(socketId) === ws) sockets.delete(socketId);
            emit({ event: "ws.close", code: ev.code, reason: ev.reason, wasClean: ev.wasClean ?? ev.code === 1000 });
          };
          return reply({ ok: true });
        }
        case "ws.send": {
          const ws = typeof p?.socketId === "string" ? sockets.get(p.socketId) : undefined;
          if (!ws) throw new Error("WebSocket が開いていません");
          if (ws.readyState !== 1) throw new Error("WebSocket がまだつながっていません");
          const data = p?.data;
          if (typeof data === "string" || data instanceof ArrayBuffer) ws.send(data);
          else if (ArrayBuffer.isView(data)) ws.send(data);
          else throw new Error("送れるのは文字列か ArrayBuffer です");
          return reply({ ok: true });
        }
        case "ws.close": {
          const id = p?.socketId;
          const ws = typeof id === "string" ? sockets.get(id) : undefined;
          if (ws) {
            const code = p?.code;
            const reason = typeof p?.reason === "string" ? p.reason.slice(0, 40) : undefined;
            if (typeof code === "number" && (code === 1000 || (code >= 3000 && code <= 4999))) ws.close(code, reason);
            else ws.close();
          }
          return reply({ ok: true });
        }
        default:
          return reply({ ok: false, error: `未対応のメソッドです: ${msg.method}` });
      }
    } catch (err) {
      reply({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  };

  /** テーマが変わったことを画面に伝える */
  const themeChanged = (theme: "light" | "dark") => h.post({ protocol: PLUGIN_PROTOCOL, event: "theme.changed", theme });

  return { handle, closeAllSockets, themeChanged };
}
