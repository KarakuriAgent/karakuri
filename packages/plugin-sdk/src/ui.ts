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

export interface PluginBridge {
  api: {
    request<T = unknown>(req: PluginBridgeRequest): Promise<PluginBridgeResponse<T>>;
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

type HostEvent = {
  protocol: typeof PLUGIN_BRIDGE_PREFIX;
  event: "theme.changed";
  theme: "light" | "dark";
};

export function createPluginBridge(timeoutMs = 30_000): PluginBridge {
  let seq = 0;
  const pending = new Map<string, { resolve(v: unknown): void; reject(e: Error): void; timer: ReturnType<typeof setTimeout> }>();
  const themeListeners = new Set<(theme: "light" | "dark") => void>();

  const win = globalThis as unknown as {
    parent?: { postMessage(data: unknown, targetOrigin: string): void };
    addEventListener?(type: string, fn: (e: { source?: unknown; data?: unknown }) => void): void;
    removeEventListener?(type: string, fn: (e: { source?: unknown; data?: unknown }) => void): void;
  };

  const onMessage = (e: { source?: unknown; data?: unknown }) => {
    if (e.source !== win.parent) return;
    const msg = e.data as RpcReply | HostEvent | undefined;
    if (!msg || typeof msg !== "object" || msg.protocol !== PLUGIN_BRIDGE_PREFIX) return;
    if ("event" in msg && msg.event === "theme.changed") {
      for (const fn of themeListeners) fn(msg.theme);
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

  const call = <T>(method: string, params?: unknown): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      if (!win.parent) {
        reject(new Error("parent window is not available"));
        return;
      }
      const id = `req_${++seq}`;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`bridge request timed out: ${method}`));
      }, timeoutMs);
      pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      const env: RpcEnvelope = { protocol: PLUGIN_BRIDGE_PREFIX, id, method, params };
      win.parent.postMessage(env, "*");
    });

  return {
    api: {
      request: <T = unknown>(req: PluginBridgeRequest) => call<PluginBridgeResponse<T>>("api.request", req),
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
      for (const [, p] of pending) {
        clearTimeout(p.timer);
        p.reject(new Error("bridge disposed"));
      }
      pending.clear();
      themeListeners.clear();
    },
  };
}
