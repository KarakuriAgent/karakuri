import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import {
  KarakuriError,
  voiceClientEventSchema,
  type Logger,
  type VoiceServerEvent,
  type VoiceSessionService,
} from "@karakuri/core";
import type { OidcAuth } from "./auth/oidc.js";
import { handlePluginWsUpgrade, isPluginWsPath, type PluginWsDeps } from "./plugin-ws.js";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_FRAME_BYTES = 512 * 1024;
const MAX_MESSAGE_BYTES = 1024 * 1024;
const PING_INTERVAL_MS = 25_000;

const OP_CONT = 0x0;
const OP_TEXT = 0x1;
const OP_BIN = 0x2;
const OP_CLOSE = 0x8;
const OP_PING = 0x9;
const OP_PONG = 0xa;

export interface UpgradeableServer {
  on(event: "upgrade", listener: (req: IncomingMessage, socket: Duplex, head: Buffer) => void): unknown;
}

function encodeWsFrame(opcode: number, payload: Uint8Array): Buffer {
  const len = payload.byteLength;
  let headerLen = 2;
  if (len >= 65536) headerLen = 10;
  else if (len >= 126) headerLen = 4;

  const out = Buffer.allocUnsafe(headerLen + len);
  out[0] = 0x80 | (opcode & 0x0f);
  if (len < 126) {
    out[1] = len;
  } else if (len < 65536) {
    out[1] = 126;
    out.writeUInt16BE(len, 2);
  } else {
    out[1] = 127;
    out.writeBigUInt64BE(BigInt(len), 2);
  }
  if (len > 0) {
    out.set(payload, headerLen);
  }
  return out;
}

function encodeClosePayload(code: number, reason: string): Uint8Array {
  const reasonBytes = Buffer.from(reason, "utf8").subarray(0, 120);
  const buf = Buffer.allocUnsafe(2 + reasonBytes.byteLength);
  buf.writeUInt16BE(code, 0);
  reasonBytes.copy(buf, 2);
  return buf;
}

function rejectHttp(socket: Duplex, status: number, statusText: string, message: string): void {
  const body = JSON.stringify({ error: { code: status === 403 ? "forbidden" : "unauthorized", message } });
  try {
    socket.write(
      `HTTP/1.1 ${status} ${statusText}\r\n` +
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

/** WebSocket の受け口：音声（/v1/voice）とプラグインの中継（/v1/plugins/:id/ws/*） */
export function attachWebSockets(
  server: UpgradeableServer,
  deps: { auth: OidcAuth; voice: VoiceSessionService; logger: Logger; plugins?: Pick<PluginWsDeps, "wsProxy"> },
): void {
  server.on("upgrade", (req, socket, head) => {
    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    const plugins = deps.plugins;
    const task =
      plugins && isPluginWsPath(pathname)
        ? handlePluginWsUpgrade(req, socket, head, { auth: deps.auth, logger: deps.logger, wsProxy: (id) => plugins.wsProxy(id) })
        : handleUpgrade(req, socket, head, deps);
    void task.catch((err) => {
      deps.logger.error("ws upgrade error", { error: String(err) });
      socket.destroy();
    });
  });
}

async function handleUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  deps: { auth: OidcAuth; voice: VoiceSessionService; logger: Logger },
): Promise<void> {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (url.pathname !== "/v1/voice") {
    rejectHttp(socket, 404, "Not Found", "WebSocket エンドポイントが見つかりません");
    return;
  }

  const upgradeHeader = String(req.headers.upgrade ?? "").toLowerCase();
  const wsKey = typeof req.headers["sec-websocket-key"] === "string" ? req.headers["sec-websocket-key"].trim() : "";
  const wsVersion = String(req.headers["sec-websocket-version"] ?? "").trim();
  if (upgradeHeader !== "websocket" || !wsKey || (wsVersion && wsVersion !== "13")) {
    rejectHttp(socket, 400, "Bad Request", "不正な WebSocket Upgrade リクエストです");
    return;
  }

  const authRes = await deps.auth.authenticateUpgrade({
    authorization: typeof req.headers.authorization === "string" ? req.headers.authorization : undefined,
    cookie: typeof req.headers.cookie === "string" ? req.headers.cookie : undefined,
    origin: typeof req.headers.origin === "string" ? req.headers.origin : undefined,
  });
  if (!authRes.ok) {
    rejectHttp(
      socket,
      authRes.status,
      authRes.status === 403 ? "Forbidden" : "Unauthorized",
      authRes.message,
    );
    return;
  }

  if ("setNoDelay" in socket && typeof socket.setNoDelay === "function") {
    socket.setNoDelay(true);
  }

  const acceptKey = createHash("sha1").update(wsKey + WS_GUID).digest("base64");
  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\n" +
      "Upgrade: websocket\r\n" +
      "Connection: Upgrade\r\n" +
      `Sec-WebSocket-Accept: ${acceptKey}\r\n\r\n`,
  );

  let closing = false;
  const writeFrame = (opcode: number, payload: Uint8Array) => {
    if (closing || socket.destroyed || !socket.writable) return;
    socket.write(encodeWsFrame(opcode, payload));
  };

  const closeWs = (code = 1000, reason = "") => {
    if (closing) return;
    closing = true;
    clearInterval(pingTimer);
    try {
      if (!socket.destroyed && socket.writable) {
        socket.write(encodeWsFrame(OP_CLOSE, encodeClosePayload(code, reason)));
      }
    } catch {
      // ignore
    }
    setTimeout(() => {
      if (!socket.destroyed) socket.destroy();
    }, 250).unref();
  };

  const pingTimer = setInterval(() => {
    writeFrame(OP_PING, new Uint8Array(0));
  }, PING_INTERVAL_MS);
  pingTimer.unref();

  let session: ReturnType<VoiceSessionService["createConnection"]>;
  try {
    session = deps.voice.createConnection({
      sendJson(event: VoiceServerEvent): void {
        writeFrame(OP_TEXT, Buffer.from(JSON.stringify(event), "utf8"));
      },
      sendBinary(pcm: Uint8Array): void {
        writeFrame(OP_BIN, pcm);
      },
      close(code = 1000, reason = ""): void {
        closeWs(code, reason);
      },
    });
  } catch (err) {
    const code = err instanceof KarakuriError ? err.code : "internal";
    const message = err instanceof Error ? err.message : String(err);
    const errEvent: VoiceServerEvent = { type: "error", code, message };
    const endEvent: VoiceServerEvent = { type: "session.ended", reason: "error", message };
    writeFrame(OP_TEXT, Buffer.from(JSON.stringify(errEvent), "utf8"));
    writeFrame(OP_TEXT, Buffer.from(JSON.stringify(endEvent), "utf8"));
    closeWs(1008, "busy");
    return;
  }

  let buf: Buffer<ArrayBufferLike> = head.byteLength > 0 ? Buffer.from(head) : Buffer.alloc(0);
  let fragOpcode: number | null = null;
  let fragChunks: Buffer[] = [];
  let fragBytes = 0;

  const dispatchMessage = (opcode: number, payload: Buffer) => {
    if (opcode === OP_BIN) {
      session.onAudioChunk(new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength));
      return;
    }
    if (opcode === OP_TEXT) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(payload.toString("utf8"));
      } catch {
        writeFrame(
          OP_TEXT,
          Buffer.from(JSON.stringify({ type: "error", code: "invalid_json", message: "JSON の形式が不正です" }), "utf8"),
        );
        return;
      }
      const checked = voiceClientEventSchema.safeParse(parsed);
      if (!checked.success) {
        writeFrame(
          OP_TEXT,
          Buffer.from(
            JSON.stringify({
              type: "error",
              code: "invalid_event",
              message: checked.error.issues.map((i) => i.message).join("; "),
            }),
            "utf8",
          ),
        );
        return;
      }
      session.onClientEvent(checked.data);
    }
  };

  const parseFrames = () => {
    while (buf.byteLength >= 2 && !closing) {
      const b0 = buf[0]!;
      const b1 = buf[1]!;
      const fin = (b0 & 0x80) !== 0;
      const rsv = b0 & 0x70;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (rsv !== 0 || !masked) {
        closeWs(1002, "protocol error");
        session.onClose();
        return;
      }

      if (payloadLen === 126) {
        if (buf.byteLength < 4) return;
        payloadLen = buf.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (buf.byteLength < 10) return;
        const big = buf.readBigUInt64BE(2);
        if (big > BigInt(MAX_FRAME_BYTES)) {
          closeWs(1009, "frame too large");
          session.onClose();
          return;
        }
        payloadLen = Number(big);
        offset = 10;
      }

      if (payloadLen > MAX_FRAME_BYTES) {
        closeWs(1009, "frame too large");
        session.onClose();
        return;
      }

      const frameTotal = offset + 4 + payloadLen;
      if (buf.byteLength < frameTotal) return;

      const maskKey = buf.subarray(offset, offset + 4);
      const data = Buffer.allocUnsafe(payloadLen);
      const src = buf.subarray(offset + 4, frameTotal);
      for (let i = 0; i < payloadLen; i++) {
        data[i] = src[i]! ^ maskKey[i & 3]!;
      }
      buf = buf.subarray(frameTotal);

      // Control frames (cannot be fragmented, payload <= 125)
      if ((opcode & 0x08) !== 0) {
        if (!fin || payloadLen > 125) {
          closeWs(1002, "invalid control frame");
          session.onClose();
          return;
        }
        if (opcode === OP_PING) {
          writeFrame(OP_PONG, data);
        } else if (opcode === OP_CLOSE) {
          closeWs(1000, "");
          session.onClose();
          return;
        }
        continue;
      }

      if (opcode === OP_CONT) {
        if (fragOpcode === null) {
          closeWs(1002, "unexpected continuation");
          session.onClose();
          return;
        }
        fragBytes += data.byteLength;
        if (fragBytes > MAX_MESSAGE_BYTES) {
          closeWs(1009, "message too large");
          session.onClose();
          return;
        }
        fragChunks.push(data);
        if (fin) {
          const full = Buffer.concat(fragChunks, fragBytes);
          const op = fragOpcode;
          fragOpcode = null;
          fragChunks = [];
          fragBytes = 0;
          dispatchMessage(op, full);
        }
      } else if (opcode === OP_TEXT || opcode === OP_BIN) {
        if (fragOpcode !== null) {
          closeWs(1002, "interleaved data frame");
          session.onClose();
          return;
        }
        if (fin) {
          dispatchMessage(opcode, data);
        } else {
          fragOpcode = opcode;
          fragChunks = [data];
          fragBytes = data.byteLength;
        }
      } else {
        closeWs(1002, "unsupported opcode");
        session.onClose();
        return;
      }
    }
  };

  if (buf.byteLength > 0) parseFrames();

  socket.on("data", (chunk: Buffer) => {
    buf = buf.byteLength === 0 ? chunk : Buffer.concat([buf, chunk]);
    parseFrames();
  });

  const onSocketEnd = () => {
    clearInterval(pingTimer);
    closing = true;
    session.onClose();
  };

  socket.on("close", onSocketEnd);
  socket.on("end", onSocketEnd);
  socket.on("error", (err) => {
    deps.logger.debug("voice ws socket error", { error: String(err) });
    onSocketEnd();
  });
}
