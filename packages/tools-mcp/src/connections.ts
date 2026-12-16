import { Client, type ClientOptions, SdkHttpError, SSEClientTransport, StreamableHTTPClientTransport, type Transport } from "@modelcontextprotocol/client";
import { httpStatus } from "./failures.js";

/** 結果の形は確かめない。実行は済んでいるので、失敗に見せるとやり直しを招く */
const acceptAll = {
  getValidator: () => (input: unknown) => ({ valid: true, data: input, errorMessage: undefined }),
} as unknown as NonNullable<ClientOptions["jsonSchemaValidator"]>;

const CONNECT_TIMEOUT_MS = 30_000;
const quiet = { debug() {}, info() {}, warn() {}, error() {} };

export interface HttpTarget {
  url: string;
  headers: Record<string, string>;
}

export interface Connection {
  client: Client;
  close(): Promise<void>;
  /** 古い仕様で、サーバーがセッションを覚えている */
  readonly session: boolean;
}

const newClient = () =>
  new Client(
    { name: "karakuri", version: "0.1.0" },
    { versionNegotiation: { mode: "auto" }, inputRequired: { autoFulfill: false }, jsonSchemaValidator: acceptAll, logger: quiet },
  );

/** つなぐだけで、覚えておかない */
export async function openConnection(target: HttpTarget): Promise<Connection> {
  const url = new URL(target.url);
  const requestInit = { headers: target.headers };
  const start = async (transport: Transport) => {
    const client = newClient();
    try {
      await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS });
      return {
        client,
        get session() {
          return !!transport.sessionId;
        },
        close: async () => {
          // 古い仕様のサーバーに、覚えているものを捨てさせる
          if (transport instanceof StreamableHTTPClientTransport && transport.sessionId) {
            await Promise.race([transport.terminateSession().catch(() => {}), new Promise((r) => setTimeout(r, 2_000).unref())]);
          }
          await client.close().catch(() => {});
        },
      };
    } catch (e) {
      await client.close().catch(() => {});
      throw e;
    }
  };
  try {
    return await start(new StreamableHTTPClientTransport(url, { requestInit }));
  } catch (e) {
    const status = httpStatus(e);
    if (status !== 400 && status !== 404 && status !== 405) throw e;
    // 古い方式しか話せないサーバー。こちらもだめなら、最初の理由を伝える
    return start(new SSEClientTransport(url, { requestInit })).catch(() => {
      throw e;
    });
  }
}

/** 提供元ごとに 1 本。使うときにつなぎ、切れたら次の呼び出しでつなぎ直す */
export class Connections {
  private readonly live = new Map<string, Promise<Connection>>();

  get(id: string, target: () => Promise<HttpTarget>): Promise<Connection> {
    const cur = this.live.get(id);
    if (cur) return cur;
    const next = target().then(openConnection);
    this.live.set(id, next);
    const forget = () => {
      if (this.live.get(id) === next) this.live.delete(id);
    };
    next.then((c) => {
      c.client.onclose = forget;
    }, forget);
    return next;
  }

  /** 次の呼び出しで、つなぎ直させる。ほかの呼び出しが新しくつないだものは消さない */
  async drop(id: string, conn: Connection): Promise<void> {
    if ((await this.live.get(id)?.catch(() => undefined)) === conn) this.live.delete(id);
  }

  async close(id: string): Promise<void> {
    const cur = this.live.get(id);
    this.live.delete(id);
    const conn = await cur?.catch(() => undefined);
    await conn?.close();
  }
}

/** セッションを忘れられた。処理の前に断られているので、送り直してよい */
export const sessionLost = (c: Connection, e: unknown) => c.session && e instanceof SdkHttpError && e.status === 404;
