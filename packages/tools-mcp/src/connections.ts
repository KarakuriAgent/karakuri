import { Client, type AuthProvider, type ClientOptions, type FetchLike, RELATED_TASK_META_KEY, type Root, SdkHttpError, SSEClientTransport, StreamableHTTPClientTransport, type Transport } from "@modelcontextprotocol/client";
import { StdioClientTransport, type StdioServerParameters } from "@modelcontextprotocol/client/stdio";
import { httpStatus } from "./failures.js";
import { type Asker, elicit, sample } from "./requests.js";
import { uiExtension } from "./apps.js";
import { catchTasks, tasksExtension } from "./tasks.js";

/** 結果の形は確かめない。実行は済んでいるので、失敗に見せるとやり直しを招く */
const acceptAll = {
  getValidator: () => (input: unknown) => ({ valid: true, data: input, errorMessage: undefined }),
} as unknown as NonNullable<ClientOptions["jsonSchemaValidator"]>;

const CONNECT_TIMEOUT_MS = 30_000;
/** 確認の文や選択肢を、対応しているサーバー（Google など）には日本語で返してもらう */
const LANGUAGE = "ja, en;q=0.5";
const quiet = { debug() {}, info() {}, warn() {}, error() {} };

export interface HttpTarget {
  url: string;
  headers: Record<string, string>;
  auth?: { authProvider: AuthProvider; fetch: FetchLike };
}

export interface Connection {
  client: Client;
  close(): Promise<void>;
  /** サーバーに伝える作業場所 */
  readonly roots?: Root[];
  /** 古い仕様で、サーバーがセッションを覚えている */
  readonly session: boolean;
  /** 動いている呼び出し。古い仕様の頼みごとには、どの呼び出しの分かが書かれていない */
  readonly active: Set<Asker>;
  /** 使えなくなった、または、もう使わない */
  readonly gone: AbortSignal;
  /** リソースの更新の知らせを受け取るもの */
  readonly watchers: Set<(uri: string) => void>;
  /** SDK が扱わない知らせを受け取るもの */
  readonly notified: Set<(n: unknown) => void>;
  lose(): void;
}

async function start(transport: Transport, o: { timeout: number; probeMs?: number; roots?: Root[] }): Promise<Connection> {
  const { roots } = o;
  const active = new Set<Asker>();
  const gone = new AbortController();
  /** 処理の番号が書いてあるか、1 つだけ動いているときだけ、その分とみなす。違う会話に質問を出さないため */
  const only = (params: { _meta?: Record<string, unknown> }) => {
    const id = (params._meta?.[RELATED_TASK_META_KEY] as { taskId?: unknown } | undefined)?.taskId;
    const own = id === undefined ? undefined : [...active].find((a) => a.taskId === id);
    if (own) return own;
    if (active.size !== 1) throw new Error("Cannot tell which call this request belongs to");
    return [...active][0]!;
  };
  const client = new Client(
    { name: "karakuri", version: "0.1.0" },
    {
      versionNegotiation: { mode: "auto", ...(o.probeMs ? { probe: { timeoutMs: o.probeMs } } : {}) },
      inputRequired: { autoFulfill: false },
      jsonSchemaValidator: acceptAll,
      extensions: [tasksExtension],
      logger: quiet,
      capabilities: { elicitation: { form: {}, url: {} }, sampling: {}, extensions: uiExtension, ...(roots ? { roots: {} } : {}) },
    },
  );
  catchTasks(client);
  if (roots) client.setRequestHandler("roots/list", () => ({ roots }));
  client.setRequestHandler("elicitation/create", (r, c) => elicit(only(r.params), r.params, c.mcpReq.signal));
  client.setRequestHandler("sampling/createMessage", (r, c) => sample(only(r.params), r.params, c.mcpReq.signal));
  const watchers = new Set<(uri: string) => void>();
  client.setNotificationHandler("notifications/resources/updated", ({ params }) => {
    for (const w of watchers) w(params.uri);
  });
  const notified = new Set<(n: unknown) => void>();
  client.fallbackNotificationHandler = async (n) => {
    for (const on of [...notified]) on(n);
  };
  client.onclose = () => gone.abort();
  // 古い仕様で知らせを受ける線は、要求の線とは別に切れる。SDK は 2 回で諦め、閉じたことにはしない
  client.onerror = (e) => {
    if (/^Maximum reconnection attempts/.test(e.message)) gone.abort();
  };
  try {
    await client.connect(transport, { timeout: o.timeout });
  } catch (e) {
    await client.close().catch(() => {});
    throw e;
  }
  return {
    client,
    active,
    gone: gone.signal,
    watchers,
    notified,
    lose: () => gone.abort(),
    ...(roots ? { roots } : {}),
    get session() {
      return !!transport.sessionId;
    },
    close: async () => {
      gone.abort();
      // 古い仕様のサーバーに、覚えているものを捨てさせる
      if (transport instanceof StreamableHTTPClientTransport && transport.sessionId) {
        await Promise.race([transport.terminateSession().catch(() => {}), new Promise((r) => setTimeout(r, 2_000).unref())]);
      }
      await client.close().catch(() => {});
    },
  };
}

export async function openHttp(target: HttpTarget): Promise<Connection> {
  const url = new URL(target.url);
  const o = { requestInit: { headers: { "Accept-Language": LANGUAGE, ...target.headers } }, ...target.auth };
  try {
    return await start(new StreamableHTTPClientTransport(url, { ...o, onInsufficientScope: "throw" }), { timeout: CONNECT_TIMEOUT_MS });
  } catch (e) {
    const status = httpStatus(e);
    if (status !== 400 && status !== 404 && status !== 405) throw e;
    // 古い方式しか話せないサーバー。こちらもだめなら、最初の理由を伝える
    return start(new SSEClientTransport(url, o), { timeout: CONNECT_TIMEOUT_MS }).catch(() => {
      throw e;
    });
  }
}

/** 新しい仕様かを確かめる間だけ、もう 1 つ起動する（SDK の動き）。npx の初回は遅いので長めに待つ */
export const openCommand = (p: StdioServerParameters, roots: Root[], onStderr: (chunk: string) => void): Promise<Connection> => {
  const transport = new StdioClientTransport({ ...p, stderr: "pipe" });
  transport.stderr?.on("data", (c: Buffer) => onStderr(c.toString("utf8")));
  return start(transport, { timeout: 40_000, probeMs: 15_000, roots });
};

/** 提供元ごとに 1 本。使うときにつなぎ、切れたら次の呼び出しでつなぎ直す */
export class Connections {
  private readonly live = new Map<string, Promise<Connection>>();

  get(id: string, open: () => Promise<Connection>): Promise<Connection> {
    const cur = this.live.get(id);
    if (cur) return cur;
    const next = open();
    this.live.set(id, next);
    const forget = () => {
      if (this.live.get(id) === next) this.live.delete(id);
    };
    next.then((c) => {
      if (c.gone.aborted) forget();
      else c.gone.addEventListener("abort", forget, { once: true });
    }, forget);
    return next;
  }

  /** 次の呼び出しで、つなぎ直させる。ほかの呼び出しが新しくつないだものは消さない */
  async drop(id: string, conn: Connection): Promise<void> {
    if ((await this.live.get(id)?.catch(() => undefined)) === conn) this.live.delete(id);
    conn.lose();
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
