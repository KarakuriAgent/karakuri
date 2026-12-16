// 長く続く処理（tasks）。番号だけを返すサーバーの、続きを待つ。待ち方は公式の ext-tasks に任せる
import { type CallToolResult, type Client, type ClientExtension, ProtocolError, type StandardSchemaV1 } from "@modelcontextprotocol/client";
import { type ConnectedMcpSessionPort, DispatchError, resultFromTaskOutcome, type SerializedTaskReference, TaskCancelledError, type TaskEnabledSession, withTasks } from "@modelcontextprotocol/ext-tasks/client";
import { ProtocolDecodeError } from "@modelcontextprotocol/ext-tasks/core";
import { externalText, type ToolResult } from "@karakuri/core";
import type { Connection } from "./connections.js";
import { fromCall } from "./content.js";
import { NeedsInput } from "./failures.js";
import { type Asker, elicit, sample } from "./requests.js";

const EXTENSION = "io.modelcontextprotocol/tasks";
const REQUEST_TIMEOUT_MS = 60_000;
const ENDPOINT = "karakuri";

/** 形は確かめない。実行は済んでいるので、失敗に見せるとやり直しを招く */
export const anything: StandardSchemaV1<unknown, unknown> = { "~standard": { version: 1, vendor: "karakuri", validate: (value) => ({ value }) } };

/** 続きの番号。DB に置く */
export type TaskRef = { v: 1 | 2; id: string };
export interface StartedTask {
  ref: TaskRef;
  expiresAt?: string;
}

/** 呼び出しの結果が、答えではなく番号だった */
export class TaskStarted extends Error {
  constructor(readonly task: StartedTask) {
    super("The call continues as a task");
  }
}

/** 新しい仕様で、番号を受け取れると伝える */
export const tasksExtension: ClientExtension = {
  id: EXTENSION,
  setup: (ctx) => ctx.acceptResultType("tools/call", "task"),
};

const isModern = (c: Client) => c.getProtocolEra() === "modern";

/** サーバーが対応している形。対応していなければ undefined */
export function tasksOf(c: Client): 1 | 2 | undefined {
  const caps = c.getServerCapabilities();
  if (isModern(c)) return caps?.extensions?.[EXTENSION] ? 2 : undefined;
  return (caps as { tasks?: { requests?: { tools?: { call?: unknown } } } } | undefined)?.tasks?.requests?.tools?.call ? 1 : undefined;
}

function startedBy(raw: unknown): StartedTask | undefined {
  const r = raw as Record<string, unknown> | null;
  const modern = r?.resultType === "task";
  const t = (modern ? r : r?.task) as { taskId?: unknown; ttlMs?: unknown; ttl?: unknown; createdAt?: unknown } | undefined;
  if (typeof t?.taskId !== "string") return undefined;
  const ttl = modern ? t.ttlMs : t.ttl;
  return { ref: { v: modern ? 2 : 1, id: t.taskId }, ...(typeof ttl === "number" ? { expiresAt: new Date(Date.now() + ttl).toISOString() } : {}) };
}

/** 番号は callTool の戻り値の形に合わず、SDK が捨ててしまう。その前に取り出す */
export function catchTasks(client: Client): void {
  const send = client.request.bind(client) as (...a: unknown[]) => Promise<unknown>;
  client.request = (async (req: { method: string }, a?: unknown, b?: unknown) => {
    if (req.method !== "tools/call" || (a && "~standard" in (a as object)) || !tasksOf(client)) return send(req, ...(a === undefined ? [] : [a]), ...(b === undefined ? [] : [b]));
    const r = await send(req, anything, a);
    const task = startedBy(r);
    if (task) throw new TaskStarted(task);
    return r;
  }) as Client["request"];
}

/** 2025-11-25 版では、番号で受けたいときに、呼ぶ側がそう書く。受けられるかは道具ごとに違う */
export async function taskParams(conn: Connection, tool: string, o: object): Promise<{ task?: Record<string, never> }> {
  if (tasksOf(conn.client) !== 1) return {};
  const { tools } = await conn.client.listTools(undefined, o);
  const support = tools.find((t) => t.name === tool)?.execution?.taskSupport;
  return support === "required" || support === "optional" ? { task: {} } : {};
}

/** つながらなくなったことと、処理そのものの失敗を分ける */
function portOf(conn: Connection, v: 1 | 2, broken: (e: unknown) => void): ConnectedMcpSessionPort {
  const { client, gone } = conn;
  const caps = client.getServerCapabilities() as { tasks?: object } | undefined;
  return {
    endpointId: ENDPOINT,
    taskCapabilities: v === 2 ? { generation: "v2", capabilities: {} } : { generation: "v1", capabilities: caps?.tasks ?? {} },
    dispatch: async (request, o = {}) => {
      try {
        const result = await client.request(request as never, anything, { timeout: REQUEST_TIMEOUT_MS, ...(o.signal ? { signal: o.signal } : {}) });
        // SDK は確かめた後で resultType を取り除くが、ext-tasks はあるものとして読む
        return { kind: "result", result: (v === 2 ? { resultType: "complete", ...(result as object) } : result) as never };
      } catch (e) {
        if (e instanceof ProtocolError) return { kind: "error", error: { code: e.code, message: e.message } };
        if (!o.signal?.aborted) broken(e);
        throw new DispatchError("MCP request failed", false, { cause: e });
      }
    },
    // サーバーからの頼みごとは、connections.ts がまとめて受ける
    onServerRequest: () => () => {},
    onNotification: (fn) => {
      const on = (n: unknown) => fn(n as never);
      conn.notified.add(on);
      return () => void conn.notified.delete(on);
    },
    onInvalidated: (fn) => {
      const on = () => fn(new Error("MCP connection closed"));
      gone.addEventListener("abort", on, { once: true });
      return () => gone.removeEventListener("abort", on);
    },
    get invalidated() {
      return gone.aborted;
    },
  };
}

/** 処理の途中で、つながらなくなった。番号は残っているので、後から待ち直せる */
export class TaskLost extends Error {}

async function withSession<R>(conn: Connection, v: 1 | 2, by: Asker | undefined, fn: (s: TaskEnabledSession) => Promise<R>, refused?: (e: unknown) => void): Promise<R> {
  let lost: { e: unknown } | undefined;
  if (tasksOf(conn.client) !== v) throw new Error("このサーバーは、続きを待つ仕組みに対応しなくなりました");
  const session = withTasks(portOf(conn, v, (e) => (lost = { e })), {
    onInputRequest: async (q) => {
      try {
        if (q.kind === "elicitation") return (await elicit(by ?? {}, q.params as never)) as never;
        if (q.kind === "sampling") return (await sample(by ?? {}, q.params as never)) as never;
        if (!conn.roots) throw new NeedsInput();
        return { roots: conn.roots } as never;
      } catch (e) {
        // このままでは、答えのないまま待ち続ける
        refused?.(e);
        throw e;
      }
    },
  });
  try {
    return await fn(session);
  } catch (e) {
    throw lost || conn.gone.aborted ? new TaskLost("Connection lost", { cause: lost?.e ?? e }) : e;
  } finally {
    await session.close().catch(() => {});
  }
}

const referenceOf = (ref: TaskRef): SerializedTaskReference =>
  ref.v === 2
    ? { endpointId: ENDPOINT, generation: "v2", taskId: ref.id as never, originalOperation: "tools/call" }
    : { endpointId: ENDPOINT, generation: "v1", taskId: ref.id as never, originalOperation: "tools/call" };

const STATE: Record<string, string> = { working: "サーバーで処理しています", input_required: "入力を待っています" };

/** 終わるまで待つ。やめるときは o.signal を使う（相手の処理は止まらない） */
export async function waitTask(conn: Connection, ref: TaskRef, by: Asker, o: { signal?: AbortSignal; onStatus?(text: string): void }): Promise<ToolResult> {
  const refusal = new AbortController();
  let reason: unknown;
  const signal = AbortSignal.any([refusal.signal, conn.gone, ...(o.signal ? [o.signal] : [])]);
  const me: Asker = { ...by, taskId: ref.id };
  conn.active.add(me);
  let asking: Promise<unknown> | undefined;
  try {
    const result = await withSession(
      conn,
      ref.v,
      me,
      async (s) => {
        const execution = await s.resumeTask<CallToolResult>(referenceOf(ref), { signal, resultCodec: { parse: (value) => ({ success: true, value: value as never }) } });
        void (async () => {
          for await (const ev of execution.updates(signal)) {
            const task = "task" in ev ? ev.task : undefined;
            if (!task) continue;
            const { status, statusMessage } = task as { status: string; statusMessage?: string };
            if (STATE[status]) o.onStatus?.(statusMessage ? `${STATE[status]}：${statusMessage}` : STATE[status]);
            // 2025-11-25 版の質問は、結果を取りに行ったときに、その返事の中で届く
            if (ref.v === 1 && status === "input_required") asking ??= conn.client.request({ method: "tasks/result", params: { taskId: ref.id } } as never, anything, { signal, timeout: 24 * 3600_000 }).catch(() => {}).finally(() => (asking = undefined));
          }
        })().catch(() => {});
        return resultFromTaskOutcome(await execution.result());
      },
      (e) => {
        reason = e;
        refusal.abort();
      },
    );
    return fromCall(result);
  } catch (e) {
    if (reason) throw reason;
    if (e instanceof TaskLost || o.signal?.aborted) throw e;
    if (e instanceof TaskCancelledError) return { content: [{ type: "text", text: "処理は、サーバー側で取り消されました" }], isError: true };
    if (e instanceof ProtocolDecodeError || (e as Error)?.cause instanceof ProtocolDecodeError) return { content: [{ type: "text", text: "サーバーの返事を読めませんでした。処理は続いているかもしれません。結果を確かめずに、やり直さないでください" }], isError: true };
    return { content: [{ type: "text", text: `処理は失敗しました。${externalText((e as Error)?.message || String(e))}` }], isError: true };
  } finally {
    conn.active.delete(me);
  }
}

export const cancelTask = (conn: Connection, ref: TaskRef): Promise<void> => withSession(conn, ref.v, undefined, (s) => s.cancelTask(ref.id as never));
