// ─────────────────────────────────────────────────────────────
// プラグイン UI（隔離 iframe）側から親画面と通信する小さなブリッジ（依存ゼロ）
// ─────────────────────────────────────────────────────────────

export const PLUGIN_BRIDGE_PREFIX = "karakuri:plugin:v1";

export interface PluginBridgeContext {
  pluginId: string;
  theme: "light" | "dark";
  placement: "sidebar" | "settings";
  pageId?: string;
}

export interface PluginBridgeBot {
  id: string;
  name: string;
  groupId?: string;
}

export interface PluginBridgeRequest {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  body?: unknown;
  headers?: Record<string, string>;
}

export interface PluginBridgeResponse<T = unknown> {
  ok: boolean;
  status: number;
  body: T;
}

type SocketEventType = "open" | "message" | "close" | "error";

/** WebSocket と同じ形で使える接続（noVNC の RFB にもそのまま渡せる）。binaryType は常に arraybuffer */
export interface PluginBridgeSocket {
  readonly CONNECTING: 0;
  readonly OPEN: 1;
  readonly CLOSING: 2;
  readonly CLOSED: 3;
  readonly url: string;
  readonly readyState: 0 | 1 | 2 | 3;
  /** つながった後に決まったサブプロトコル */
  readonly protocol: string;
  binaryType: "arraybuffer";
  onopen: ((ev: { type: "open" }) => void) | null;
  onmessage: ((ev: { type: "message"; data: string | ArrayBuffer }) => void) | null;
  onclose: ((ev: { type: "close"; code: number; reason: string; wasClean: boolean }) => void) | null;
  onerror: ((ev: { type: "error" }) => void) | null;
  addEventListener(type: SocketEventType, fn: (ev: any) => void): void;
  removeEventListener(type: SocketEventType, fn: (ev: any) => void): void;
  send(data: string | ArrayBuffer | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
}

/** 1 回で送る大きさ。本体（packages/client の UPLOAD_CHUNK_BYTES）と同じ値 */
export const PLUGIN_UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024;

/** 本体に送ったファイル。プラグインの API に id を渡し、サーバー側は ctx.uploads.get(id) で受け取る */
export interface PluginUploadResult {
  id: string;
  name: string;
  mimeType: string;
  size: number;
}

export interface PluginBridge {
  api: {
    request<T = unknown>(req: PluginBridgeRequest): Promise<PluginBridgeResponse<T>>;
  };
  uploads: {
    /**
     * ファイルを本体へ送る（docs/uploads.md）。4 MB 以下は 1 回で、大きいものは分けて送る。
     * 送れたファイルは、このプラグインだけが ctx.uploads から読める
     */
    upload(file: Blob, o?: { name?: string; onProgress?(received: number, size: number): void }): Promise<PluginUploadResult>;
  };
  ws: {
    /** プラグイン自身の WebSocket 中継（/v1/plugins/:pluginId/ws/*）につなぐ。path は / 始まり */
    connect(path: string, protocols?: string | string[]): PluginBridgeSocket;
  };
  host: {
    getContext(): Promise<PluginBridgeContext>;
    listBots(): Promise<PluginBridgeBot[]>;
    navigate(path: string): Promise<void>;
    notify(message: string, kind?: "info" | "success" | "error"): Promise<void>;
  };
  onThemeChange(fn: (theme: "light" | "dark") => void): () => void;
  dispose(): void;
}

type RpcEnvelope = {
  protocol: typeof PLUGIN_BRIDGE_PREFIX;
  id: string;
  method: string;
  params?: unknown;
};

type RpcReply = {
  protocol: typeof PLUGIN_BRIDGE_PREFIX;
  id: string;
  ok: boolean;
  result?: unknown;
  error?: string;
};

type HostEvent =
  | {
      protocol: typeof PLUGIN_BRIDGE_PREFIX;
      event: "theme.changed";
      theme: "light" | "dark";
    }
  | {
      protocol: typeof PLUGIN_BRIDGE_PREFIX;
      event: "ws.open" | "ws.message" | "ws.close" | "ws.error";
      socketId: string;
      protocolName?: string;
      data?: string | ArrayBuffer;
      code?: number;
      reason?: string;
      wasClean?: boolean;
    };

interface SocketSink {
  handle(ev: Extract<HostEvent, { socketId: string }>): void;
  fail(): void;
}

export function createPluginBridge(timeoutMs = 30_000): PluginBridge {
  let seq = 0;
  const pending = new Map<string, { resolve(v: unknown): void; reject(e: Error): void; timer: ReturnType<typeof setTimeout> }>();
  const themeListeners = new Set<(theme: "light" | "dark") => void>();
  const sockets = new Map<string, SocketSink>();
  const bridgeId = Math.random().toString(36).slice(2, 10);

  const win = globalThis as unknown as {
    parent?: { postMessage(data: unknown, targetOrigin: string): void };
    addEventListener?(type: string, fn: (e: { source?: unknown; data?: unknown }) => void): void;
    removeEventListener?(type: string, fn: (e: { source?: unknown; data?: unknown }) => void): void;
  };

  const onMessage = (e: { source?: unknown; data?: unknown }) => {
    if (e.source !== win.parent) return;
    const msg = e.data as RpcReply | HostEvent | undefined;
    if (!msg || typeof msg !== "object" || msg.protocol !== PLUGIN_BRIDGE_PREFIX) return;
    if ("event" in msg) {
      if (msg.event === "theme.changed") {
        for (const fn of themeListeners) fn(msg.theme);
      } else if (typeof msg.socketId === "string") {
        sockets.get(msg.socketId)?.handle(msg);
      }
      return;
    }
    if ("id" in msg) {
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.ok) p.resolve(msg.result);
      else p.reject(new Error(msg.error ?? "bridge request failed"));
    }
  };

  win.addEventListener?.("message", onMessage);

  const call = <T>(method: string, params?: unknown, wait = timeoutMs): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      if (!win.parent) {
        reject(new Error("parent window is not available"));
        return;
      }
      const id = `req_${++seq}`;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`bridge request timed out: ${method}`));
      }, wait);
      pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      const env: RpcEnvelope = { protocol: PLUGIN_BRIDGE_PREFIX, id, method, params };
      win.parent.postMessage(env, "*");
    });

  return {
    api: {
      request: <T = unknown>(req: PluginBridgeRequest) => call<PluginBridgeResponse<T>>("api.request", req),
    },
    uploads: {
      async upload(file, o = {}) {
        type Info = PluginUploadResult & { received: number; done: boolean };
        const size = file.size;
        const piece = async (at: number) => file.slice(at, Math.min(size, at + PLUGIN_UPLOAD_CHUNK_BYTES)).arrayBuffer();
        // 4 MB を遅い回線で送っても切れないよう、待つ時間を長めにする
        const wait = Math.max(timeoutMs, 120_000);
        const name = o.name ?? (file as Blob & { name?: string }).name ?? "file";
        let info = await call<Info>("uploads.begin", { name, size, mimeType: file.type, data: await piece(0) }, wait);
        o.onProgress?.(info.received, size);
        while (!info.done) {
          info = await call<Info>("uploads.append", { id: info.id, offset: info.received, data: await piece(info.received) }, wait);
          o.onProgress?.(info.received, size);
        }
        return { id: info.id, name: info.name, mimeType: info.mimeType, size: info.size };
      },
    },
    ws: {
      connect(path: string, protocols?: string | string[]) {
        const socketId = `ws_${bridgeId}_${++seq}`;
        const sock = createBridgeSocket(socketId, path, call, () => sockets.delete(socketId));
        sockets.set(socketId, sock.sink);
        const list = protocols === undefined ? [] : Array.isArray(protocols) ? protocols : [protocols];
        call<void>("ws.open", { socketId, path, protocols: list }).catch(() => sock.sink.fail());
        return sock.socket;
      },
    },
    host: {
      getContext: () => call<PluginBridgeContext>("host.getContext"),
      listBots: () => call<PluginBridgeBot[]>("host.listBots"),
      navigate: (path: string) => call<void>("host.navigate", { path }),
      notify: (message: string, kind: "info" | "success" | "error" = "info") => call<void>("host.notify", { message, kind }),
    },
    onThemeChange(fn) {
      themeListeners.add(fn);
      return () => themeListeners.delete(fn);
    },
    dispose() {
      win.removeEventListener?.("message", onMessage);
      for (const s of [...sockets.values()]) s.fail();
      sockets.clear();
      for (const [, p] of pending) {
        clearTimeout(p.timer);
        p.reject(new Error("bridge disposed"));
      }
      pending.clear();
      themeListeners.clear();
    },
  };
}

function createBridgeSocket(
  socketId: string,
  path: string,
  call: <T>(method: string, params?: unknown) => Promise<T>,
  forget: () => void,
): { socket: PluginBridgeSocket; sink: SocketSink } {
  const listeners: Record<SocketEventType, Set<(ev: any) => void>> = { open: new Set(), message: new Set(), close: new Set(), error: new Set() };
  let readyState: 0 | 1 | 2 | 3 = 0;
  let protocol = "";

  const fire = (type: SocketEventType, ev: Record<string, unknown>) => {
    const event = { type, ...ev };
    const handler = socket[`on${type}` as const] as ((e: any) => void) | null;
    if (handler) handler(event);
    for (const fn of listeners[type]) fn(event);
  };
  const finish = (code: number, reason: string, wasClean: boolean) => {
    if (readyState === 3) return;
    readyState = 3;
    forget();
    fire("close", { code, reason, wasClean });
  };

  const socket: PluginBridgeSocket = {
    CONNECTING: 0,
    OPEN: 1,
    CLOSING: 2,
    CLOSED: 3,
    url: path,
    get readyState() {
      return readyState;
    },
    get protocol() {
      return protocol;
    },
    binaryType: "arraybuffer",
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    addEventListener(type, fn) {
      listeners[type]?.add(fn);
    },
    removeEventListener(type, fn) {
      listeners[type]?.delete(fn);
    },
    send(data) {
      if (readyState !== 1) throw new Error("WebSocket is not open");
      let payload: string | ArrayBuffer;
      if (typeof data === "string" || data instanceof ArrayBuffer) payload = data;
      else payload = new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice().buffer;
      call<void>("ws.send", { socketId, data: payload }).catch(() => {
        // 親が送れなかったときは、閉じた通知が別に届く
      });
    },
    close(code, reason) {
      if (readyState >= 2) return;
      readyState = 2;
      call<void>("ws.close", { socketId, code, reason }).catch(() => finish(code ?? 1006, reason ?? "", false));
    },
  };

  const sink: SocketSink = {
    handle(ev) {
      if (ev.event === "ws.open") {
        if (readyState !== 0) return;
        readyState = 1;
        protocol = ev.protocolName ?? "";
        fire("open", {});
      } else if (ev.event === "ws.message") {
        if (readyState === 1 && ev.data !== undefined) fire("message", { data: ev.data });
      } else if (ev.event === "ws.error") {
        fire("error", {});
      } else if (ev.event === "ws.close") {
        finish(ev.code ?? 1006, ev.reason ?? "", ev.wasClean ?? false);
      }
    },
    fail() {
      if (readyState === 3) return;
      fire("error", {});
      finish(1006, "", false);
    },
  };
  return { socket, sink };
}
