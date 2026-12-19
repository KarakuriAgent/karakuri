// ─────────────────────────────────────────────────────────────
// プラグイン向けの認証付き WebSocket 中継（/v1/plugins/:pluginId/ws/*）
// 接続先はプラグインが決め、本体はログインを確かめてからバイト列をそのまま流す
// ─────────────────────────────────────────────────────────────
import { createHash } from "node:crypto";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import type { Socket } from "node:net";
import type { Duplex } from "node:stream";
import { KarakuriError, type Logger } from "@karakuri/core";
import type { PluginWebSocketResolver, PluginWebSocketTarget } from "@karakuri/plugin-sdk";
import type { OidcAuth } from "./auth/oidc.js";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const PATH_RE = /^\/v1\/plugins\/([^/]+)\/ws(\/.*)?$/;
const RESOLVE_TIMEOUT_MS = 10_000;
const CONNECT_TIMEOUT_MS = 10_000;
/** 止めた・入れ替えたプラグインの接続を切るまでの間隔 */
const LIVENESS_CHECK_MS = 5_000;
const MAX_CONNECTIONS_PER_PLUGIN = 16;
/** 中継先へ足せないヘッダ（WebSocket の取り決めと接続の制御は本体が持つ） */
const RESERVED_HEADERS = /^(host|connection|upgrade|content-length|transfer-encoding|keep-alive|proxy-.*|te|trailer|sec-websocket-.*)$/i;
const HEADER_NAME_RE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
/** 中継先の 101 応答からブラウザへ返すヘッダ */
const PASS_BACK_HEADERS = new Set(["sec-websocket-protocol", "sec-websocket-extensions"]);

const STATUS: Record<KarakuriError["code"], number> = {
  invalid: 400,
  unauthorized: 401,
  not_found: 404,
  conflict: 409,
  busy: 409,
  upstream: 502,
};

const STATUS_TEXT: Record<number, string> = {
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  409: "Conflict",
  429: "Too Many Requests",
  500: "Internal Server Error",
  502: "Bad Gateway",
  504: "Gateway Timeout",
};

const CODE_OF_STATUS: Record<number, string> = { 401: "unauthorized", 403: "forbidden", 404: "not_found", 429: "busy" };

export interface PluginWsDeps {
  auth: OidcAuth;
  /** プラグインの WebSocket 中継先を決める関数を引く。止まっているプラグインは undefined */
  wsProxy(pluginId: string): PluginWebSocketResolver | undefined;
  logger: Logger;
}

export function isPluginWsPath(pathname: string): boolean {
  return PATH_RE.test(pathname);
}

function reject(socket: Duplex, status: number, message: string): void {
  const code = CODE_OF_STATUS[status] ?? (status >= 500 ? "upstream" : "invalid");
  const body = JSON.stringify({ error: { code, message } });
  try {
    socket.write(
      `HTTP/1.1 ${status} ${STATUS_TEXT[status] ?? "Error"}\r\n` +
        `Content-Type: application/json; charset=utf-8\r\n` +
        `Content-Length: ${Buffer.byteLength(body)}\r\n` +
        `Connection: close\r\n\r\n` +
        body,
    );
  } catch {
    // ignore
  }
  socket.destroy();
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, rejectP) => {
    const t = setTimeout(() => rejectP(new KarakuriError("upstream", "プラグインが中継先を時間内に返しませんでした")), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        rejectP(e);
      },
    );
  });
}

/** プラグインが返した中継先を確かめ、接続に使う形にする */
export function normalizeTarget(target: PluginWebSocketTarget): { url: URL; headers: Record<string, string> } {
  if (!target || typeof target.url !== "string") throw new KarakuriError("upstream", "WebSocket の中継先が返されませんでした");
  let url: URL;
  try {
    url = new URL(target.url);
  } catch {
    throw new KarakuriError("upstream", "WebSocket の中継先 URL が不正です");
  }
  if (url.protocol !== "ws:" && url.protocol !== "wss:") throw new KarakuriError("upstream", "WebSocket の中継先は ws:// か wss:// にしてください");
  if (url.username || url.password) throw new KarakuriError("upstream", "中継先 URL に認証情報を含めず、headers で渡してください");
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(target.headers ?? {})) {
    if (typeof v !== "string") continue;
    if (!HEADER_NAME_RE.test(k) || RESERVED_HEADERS.test(k)) throw new KarakuriError("upstream", `中継先へのヘッダ '${k}' は指定できません`);
    if (/[\r\n\0]/.test(v)) throw new KarakuriError("upstream", `中継先へのヘッダ '${k}' の値が不正です`);
    headers[k] = v;
  }
  return { url, headers };
}

const live = new Map<string, number>();

/** /v1/plugins/:pluginId/ws/* の Upgrade を受け、ログインを確かめてからプラグインの中継先へつなぐ */
export async function handlePluginWsUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, deps: PluginWsDeps): Promise<void> {
  const url = new URL(req.url ?? "/", "http://localhost");
  const m = PATH_RE.exec(url.pathname);
  if (!m) {
    reject(socket, 404, "WebSocket エンドポイントが見つかりません");
    return;
  }
  let pluginId: string;
  try {
    pluginId = decodeURIComponent(m[1]!);
  } catch {
    reject(socket, 404, "WebSocket エンドポイントが見つかりません");
    return;
  }
  const subPath = m[2] ?? "/";

  const upgradeHeader = String(req.headers.upgrade ?? "").toLowerCase();
  const wsKey = typeof req.headers["sec-websocket-key"] === "string" ? req.headers["sec-websocket-key"].trim() : "";
  const wsVersion = String(req.headers["sec-websocket-version"] ?? "").trim();
  if (upgradeHeader !== "websocket" || !wsKey || (wsVersion && wsVersion !== "13")) {
    reject(socket, 400, "不正な WebSocket Upgrade リクエストです");
    return;
  }

  const authRes = await deps.auth.authenticateUpgrade({
    authorization: typeof req.headers.authorization === "string" ? req.headers.authorization : undefined,
    cookie: typeof req.headers.cookie === "string" ? req.headers.cookie : undefined,
    origin: typeof req.headers.origin === "string" ? req.headers.origin : undefined,
  });
  if (!authRes.ok) {
    reject(socket, authRes.status, authRes.message);
    return;
  }

  const resolver = deps.wsProxy(pluginId);
  if (!resolver) {
    reject(socket, 404, "WebSocket の中継がありません");
    return;
  }
  if ((live.get(pluginId) ?? 0) >= MAX_CONNECTIONS_PER_PLUGIN) {
    reject(socket, 429, "このプラグインの WebSocket 接続が多すぎます");
    return;
  }

  const protocolHeader = typeof req.headers["sec-websocket-protocol"] === "string" ? req.headers["sec-websocket-protocol"] : "";
  const protocols = protocolHeader
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const logger = deps.logger;

  let target: { url: URL; headers: Record<string, string> };
  try {
    const raw = await withTimeout(
      Promise.resolve().then(() =>
        resolver({
          path: subPath,
          search: url.search,
          protocols,
          user: { sub: authRes.user.sub, ...(authRes.user.email ? { email: authRes.user.email } : {}), ...(authRes.user.name ? { name: authRes.user.name } : {}) },
        }),
      ),
      RESOLVE_TIMEOUT_MS,
    );
    if (!raw) {
      reject(socket, 404, "WebSocket の中継先がありません");
      return;
    }
    target = normalizeTarget(raw);
  } catch (err) {
    if (err instanceof KarakuriError) {
      reject(socket, STATUS[err.code] ?? 500, err.message);
    } else {
      logger.error("plugin ws resolve failed", { pluginId, error: String(err) });
      reject(socket, 500, "WebSocket の中継先を決められませんでした");
    }
    return;
  }
  if (socket.destroyed) return;

  const secure = target.url.protocol === "wss:";
  const upstreamHeaders: Record<string, string> = {
    ...target.headers,
    Host: target.url.host,
    Connection: "Upgrade",
    Upgrade: "websocket",
    "Sec-WebSocket-Version": "13",
    "Sec-WebSocket-Key": wsKey,
  };
  if (protocolHeader) upstreamHeaders["Sec-WebSocket-Protocol"] = protocolHeader;
  const ext = req.headers["sec-websocket-extensions"];
  if (typeof ext === "string" && ext) upstreamHeaders["Sec-WebSocket-Extensions"] = ext;

  const upReq = (secure ? httpsRequest : httpRequest)({
    protocol: secure ? "https:" : "http:",
    hostname: target.url.hostname.replace(/^\[|\]$/g, ""),
    port: target.url.port || (secure ? 443 : 80),
    path: `${target.url.pathname}${target.url.search}`,
    method: "GET",
    headers: upstreamHeaders,
    timeout: CONNECT_TIMEOUT_MS,
  });

  // 中継先とつながる前にブラウザが切れたら、中継先への接続も捨てる
  const onEarlyClose = () => upReq.destroy();
  socket.once("close", onEarlyClose);

  upReq.on("timeout", () => {
    upReq.destroy();
    socket.off("close", onEarlyClose);
    reject(socket, 504, "WebSocket の中継先が応答しません");
  });
  upReq.on("error", (err) => {
    socket.off("close", onEarlyClose);
    if (socket.destroyed) return;
    logger.warn("plugin ws upstream error", { pluginId, error: String(err) });
    reject(socket, 502, "WebSocket の中継先に接続できません");
  });
  upReq.on("response", (res) => {
    socket.off("close", onEarlyClose);
    res.resume();
    logger.warn("plugin ws upstream refused", { pluginId, status: res.statusCode });
    reject(socket, 502, `WebSocket の中継先が接続を断りました（${res.statusCode}）`);
  });
  upReq.on("upgrade", (res, upSocket: Socket, upHead: Buffer) => {
    socket.off("close", onEarlyClose);
    const expected = createHash("sha1").update(wsKey + WS_GUID).digest("base64");
    if (String(res.headers["sec-websocket-accept"] ?? "") !== expected) {
      upSocket.destroy();
      reject(socket, 502, "WebSocket の中継先の応答が不正です");
      return;
    }
    if (socket.destroyed) {
      upSocket.destroy();
      return;
    }

    let lines = "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" + `Sec-WebSocket-Accept: ${expected}\r\n`;
    for (const name of PASS_BACK_HEADERS) {
      const v = res.headers[name];
      if (typeof v === "string" && v && !/[\r\n]/.test(v)) lines += `${name}: ${v}\r\n`;
    }
    socket.write(lines + "\r\n");

    live.set(pluginId, (live.get(pluginId) ?? 0) + 1);
    logger.info("plugin ws connected", { pluginId, path: subPath });

    for (const s of [socket, upSocket] as Duplex[]) {
      const tcp = s as Partial<Socket>;
      tcp.setNoDelay?.(true);
      tcp.setTimeout?.(0);
      tcp.setKeepAlive?.(true, 30_000);
    }
    if (upHead.byteLength > 0) socket.write(upHead);
    if (head.byteLength > 0) upSocket.write(head);

    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      clearInterval(liveness);
      live.set(pluginId, Math.max(0, (live.get(pluginId) ?? 1) - 1));
      socket.destroy();
      upSocket.destroy();
      logger.info("plugin ws closed", { pluginId, path: subPath });
    };
    // プラグインを止めた・入れ替えたら、開いている接続も切る
    const liveness = setInterval(() => {
      if (deps.wsProxy(pluginId) !== resolver) close();
    }, LIVENESS_CHECK_MS);
    liveness.unref();

    socket.on("error", close);
    upSocket.on("error", close);
    socket.on("close", close);
    upSocket.on("close", close);
    socket.pipe(upSocket);
    upSocket.pipe(socket);
  });
  upReq.end();
}
