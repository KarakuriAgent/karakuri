import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { KarakuriError } from "@karakuri/core";
import type { PluginWebSocketRequest, PluginWebSocketResolver } from "@karakuri/plugin-sdk";
import type { OidcAuth } from "../src/auth/oidc.js";
import { normalizeTarget } from "../src/plugin-ws.js";
import { attachWebSockets } from "../src/ws.js";

const silent = { debug() {}, info() {}, warn() {}, error() {} };

/** WebSocket に切り替わった接続は server.close() で閉じないので、覚えておいて後で切る */
function track(server: Server): Server {
  const conns = new Set<Duplex>();
  server.on("connection", (c) => {
    conns.add(c);
    c.on("close", () => conns.delete(c));
  });
  (server as Server & { destroyAll?: () => void }).destroyAll = () => {
    for (const c of conns) c.destroy();
  };
  return server;
}
const WsCtor = (globalThis as unknown as { WebSocket: new (url: string, opts?: unknown) => any }).WebSocket;

/** Bearer good だけ通す認証 */
const auth = {
  async authenticateUpgrade(h: { authorization?: string }) {
    if (h.authorization === "Bearer good") return { ok: true as const, user: { sub: "u1", email: "u@example.com" }, authVia: "bearer" as const };
    return { ok: false as const, status: 401 as const, message: "ログインが必要です" };
  },
} as unknown as OidcAuth;

/** 受け取ったヘッダを覚えて、届いたフレームの中身をそのまま返す最小の WebSocket サーバー */
function startUpstream(): Promise<{ server: Server; port: number; seen: IncomingMessage[] }> {
  const seen: IncomingMessage[] = [];
  const server = track(
    createServer((_req, res) => {
      res.writeHead(403).end();
    }),
  );
  server.on("upgrade", (req: IncomingMessage, socket: Duplex) => {
    seen.push(req);
    if (req.url?.startsWith("/refuse")) {
      socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    const key = String(req.headers["sec-websocket-key"]);
    const accept = createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    const proto = req.headers["sec-websocket-protocol"] ? `Sec-WebSocket-Protocol: ${String(req.headers["sec-websocket-protocol"]).split(",")[0]!.trim()}\r\n` : "";
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n${proto}\r\n`);
    socket.on("data", (buf: Buffer) => {
      // 小さなマスク付きフレームだけを想定してほどき、マスクなしで送り返す
      const op = buf[0]! & 0x0f;
      const len = buf[1]! & 0x7f;
      const mask = buf.subarray(2, 6);
      const payload = Buffer.from(buf.subarray(6, 6 + len).map((b, i) => b ^ mask[i % 4]!));
      if (op === 0x8) {
        socket.end(Buffer.from([0x88, 0x00]));
        return;
      }
      socket.write(Buffer.concat([Buffer.from([0x80 | op, payload.length]), payload]));
    });
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r({ server, port: (server.address() as AddressInfo).port, seen })));
}

function startKarakuri(wsProxy: (id: string) => PluginWebSocketResolver | undefined): Promise<{ server: Server; port: number }> {
  const server = track(createServer((_req, res) => res.writeHead(404).end()));
  attachWebSockets(server, { auth, voice: {} as never, logger: silent, plugins: { wsProxy } });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r({ server, port: (server.address() as AddressInfo).port })));
}

function open(url: string, opts?: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const ws = new WsCtor(url, opts);
    ws.binaryType = "arraybuffer";
    ws.onopen = () => resolve(ws);
    ws.onerror = () => reject(new Error("ws error"));
  });
}

function nextMessage(ws: any): Promise<string | ArrayBuffer> {
  return new Promise((r) => {
    ws.onmessage = (ev: { data: string | ArrayBuffer }) => r(ev.data);
  });
}

describe("plugin WebSocket relay", () => {
  const servers: Server[] = [];
  afterEach(async () => {
    for (const s of servers.splice(0)) {
      (s as Server & { destroyAll?: () => void }).destroyAll?.();
      await new Promise((r) => s.close(r));
    }
  });

  it("relays frames both ways after login and passes plugin headers, not browser credentials", async () => {
    const up = await startUpstream();
    servers.push(up.server);
    const calls: PluginWebSocketRequest[] = [];
    const resolver: PluginWebSocketResolver = (req) => {
      calls.push(req);
      return { url: `ws://127.0.0.1:${up.port}/websockify`, headers: { Authorization: "Bearer upstream-secret" } };
    };
    const k = await startKarakuri((id) => (id === "desk" ? resolver : undefined));
    servers.push(k.server);

    const ws = await open(`ws://127.0.0.1:${k.port}/v1/plugins/desk/ws/vnc?x=1`, { headers: { Authorization: "Bearer good" }, protocols: ["binary"] });
    expect(ws.protocol).toBe("binary");
    const echoed = nextMessage(ws);
    ws.send("こんにちは");
    expect(await echoed).toBe("こんにちは");
    const echoedBin = nextMessage(ws);
    ws.send(new Uint8Array([1, 2, 3]).buffer);
    expect([...new Uint8Array((await echoedBin) as ArrayBuffer)]).toEqual([1, 2, 3]);
    ws.close();

    expect(calls[0]).toMatchObject({ path: "/vnc", search: "?x=1", protocols: ["binary"], user: { sub: "u1", email: "u@example.com" } });
    expect(up.seen[0]!.url).toBe("/websockify");
    expect(up.seen[0]!.headers.authorization).toBe("Bearer upstream-secret");
    expect(up.seen[0]!.headers.cookie).toBeUndefined();
  });

  it("refuses without login, unknown plugins, missing targets and upstream refusals", async () => {
    const up = await startUpstream();
    servers.push(up.server);
    const k = await startKarakuri((id) => {
      if (id === "desk") return (req) => (req.path === "/none" ? undefined : { url: `ws://127.0.0.1:${up.port}${req.path}` });
      if (id === "bad") return () => {
        throw new KarakuriError("invalid", "設定がありません");
      };
      return undefined;
    });
    servers.push(k.server);
    const base = `ws://127.0.0.1:${k.port}/v1/plugins`;
    const good = { headers: { Authorization: "Bearer good" } };

    await expect(open(`${base}/desk/ws/vnc`)).rejects.toThrow();
    await expect(open(`${base}/other/ws/vnc`, good)).rejects.toThrow();
    await expect(open(`${base}/desk/ws/none`, good)).rejects.toThrow();
    await expect(open(`${base}/bad/ws/vnc`, good)).rejects.toThrow();
    await expect(open(`${base}/desk/ws/refuse`, good)).rejects.toThrow();
    // 失敗した接続が中継先に届いたのは refuse だけ
    expect(up.seen.map((r) => r.url)).toEqual(["/refuse"]);
  });

  it("closes open relays when the plugin is stopped", async () => {
    const up = await startUpstream();
    servers.push(up.server);
    let resolver: PluginWebSocketResolver | undefined = () => ({ url: `ws://127.0.0.1:${up.port}/` });
    const k = await startKarakuri(() => resolver);
    servers.push(k.server);
    const ws = await open(`ws://127.0.0.1:${k.port}/v1/plugins/desk/ws/`, { headers: { Authorization: "Bearer good" } });
    const closed = new Promise((r) => (ws.onclose = r));
    resolver = undefined;
    await closed;
  }, 15_000);

  it("validates plugin targets", () => {
    expect(normalizeTarget({ url: "wss://h.example/x?a=1", headers: { Authorization: "Bearer t", Origin: "http://h.example" } }).url.href).toBe("wss://h.example/x?a=1");
    for (const t of [
      { url: "http://h.example/" },
      { url: "ws://user:pass@h.example/" },
      { url: "not a url" },
      { url: "ws://h.example/", headers: { "Sec-WebSocket-Key": "x" } },
      { url: "ws://h.example/", headers: { Host: "evil" } },
      { url: "ws://h.example/", headers: { "X-A": "a\r\nb" } },
    ]) {
      expect(() => normalizeTarget(t as never), JSON.stringify(t)).toThrow(KarakuriError);
    }
  });
});
