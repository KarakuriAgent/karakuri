import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { ToolContext, ToolProviderRuntime } from "@karakuri/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mcpHttpTools } from "../src/index.js";

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const c of closers.splice(0).reverse()) await c();
});

const QUESTION = { mode: "form", message: "色は？", requestedSchema: { type: "object", properties: { c: { type: "string" } } } };
type Task = { status: string; statusMessage?: string; result?: object; error?: object; inputRequests?: object };

/** SDK のサーバーは tasks に対応していないので、通信を直接書く */
async function boot(era: "2026" | "2025", o: { support?: string; immediate?: boolean; askFirst?: boolean } = {}) {
  const task: Task = { status: "working" };
  const got: { method: string; params: any; headers: any }[] = [];
  let down = false;
  let finish: (() => void) | undefined;
  const modern = era === "2026";
  const now = new Date().toISOString();
  const view = () => {
    const base = { taskId: "t1", createdAt: now, lastUpdatedAt: now, status: task.status, ...(task.statusMessage ? { statusMessage: task.statusMessage } : {}) };
    return modern
      ? { resultType: "complete", ...base, ttlMs: 3600_000, pollIntervalMs: 10, ...(task.result ? { result: task.result } : {}), ...(task.error ? { error: task.error } : {}), ...(task.inputRequests ? { inputRequests: task.inputRequests } : {}) }
      : { ...base, ttl: 3600_000, pollInterval: 10 };
  };
  const tool = { name: "build", description: "作る", inputSchema: { type: "object", properties: {} }, outputSchema: { type: "object", properties: {} }, ...(modern ? {} : { execution: { taskSupport: o.support ?? "optional" } }) };
  const answer = (method: string, params: any): object => {
    switch (method) {
      case "server/discover":
        if (!modern) throw { code: -32601, message: "no" };
        return { resultType: "complete", supportedVersions: ["2026-07-28"], capabilities: { tools: {}, extensions: { "io.modelcontextprotocol/tasks": {} } }, serverInfo: { name: "t", version: "1" }, ttlMs: 0, cacheScope: "private" };
      case "initialize":
        return { protocolVersion: "2025-11-25", capabilities: { tools: {}, tasks: { cancel: {}, requests: { tools: { call: {} } } } }, serverInfo: { name: "t", version: "1" } };
      case "tools/list":
        return { ...(modern ? { resultType: "complete", ttlMs: 0, cacheScope: "private" } : {}), tools: [tool] };
      case "tools/call":
        if (o.askFirst && !params.inputResponses) return { resultType: "input_required", inputRequests: { q: { method: "elicitation/create", params: QUESTION } }, requestState: "s" };
        if (o.immediate || (!modern && !params.task)) return { ...(modern ? { resultType: "complete" } : {}), content: [{ type: "text", text: "すぐ" }], structuredContent: {} };
        return modern ? { ...view(), resultType: "task" } : { task: view() };
      case "tasks/get":
        return view();
      case "tasks/result":
        return task.result!;
      case "tasks/update":
        task.status = "working";
        delete task.inputRequests;
        return { resultType: "complete" };
      case "tasks/cancel":
        task.status = "cancelled";
        return modern ? { resultType: "complete" } : view();
    }
    return {};
  };
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    if (down) return void req.socket.destroy();
    if (req.method !== "POST") return void res.writeHead(405).end();
    const m = JSON.parse(Buffer.concat(chunks).toString());
    got.push({ method: m.method, params: m.params, headers: req.headers });
    if (m.id === "ask-1") {
      Object.assign(task, { status: "completed", result: { content: [{ type: "text", text: `${m.result.content.c}でできた` }] } });
      finish?.();
      return void res.writeHead(202).end();
    }
    if (m.method === "tasks/result" && task.status === "input_required") {
      // 2025-11-25 版は、結果を待つ返事の中で質問する
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ jsonrpc: "2.0", id: "ask-1", method: "elicitation/create", params: { ...QUESTION, _meta: { "io.modelcontextprotocol/related-task": { taskId: "t1" } } } })}\n\n`);
      finish = () => res.end(`data: ${JSON.stringify({ jsonrpc: "2.0", id: m.id, result: task.result })}\n\n`);
      return;
    }
    if (m.id === undefined) return void res.writeHead(202).end();
    let body: object;
    try {
      body = { jsonrpc: "2.0", id: m.id, result: answer(m.method, m.params) };
    } catch (error) {
      body = { jsonrpc: "2.0", id: m.id, error };
    }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))));
  const d = mcpHttpTools();
  closers.push(() => d.close!("x"));
  const p: ToolProviderRuntime = { id: "x", name: "工場", config: d.parseConfig({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, auth: "none" }), secret: async () => undefined, setInternalSecret: async () => true };
  const run = (ctx: Partial<ToolContext> = {}) => d.execute(p, "build", {}, { runId: "r", sessionId: "s", callId: "c", agentId: "a", settings: {}, agentSecret: async () => undefined, ...ctx });
  return { d, p, run, task, got, setDown: (x: boolean) => void (down = x), calls: (m: string) => got.filter((g) => g.method === m) };
}
const text = (r: { content: any[] }) => r.content.map((c) => c.text).join("\n");
const done = { content: [{ type: "text", text: "できた" }] };

describe.each(["2026", "2025"] as const)("long work on a %s server", (era) => {
  it("offers the checking tool and waits for the result in place", async () => {
    const t = await boot(era);
    const tools = await t.d.discover(t.p, AbortSignal.timeout(5000));
    expect(tools.map((x) => x.name)).toEqual(["build", "mcp_check_task"]);
    t.task.statusMessage = "半分";
    const onUpdate = vi.fn();
    const r = t.run({ onUpdate });
    await vi.waitFor(() => expect(JSON.stringify(onUpdate.mock.calls)).toContain("半分"));
    Object.assign(t.task, { status: "completed", result: done });
    const x = await r;
    expect(x.isError).toBeUndefined();
    expect(text(x)).toContain("できた");
    expect(t.calls("tools/call")).toHaveLength(1);
  });

  it("hands over after a while, and the result can be collected later", async () => {
    const t = await boot(era);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], shouldAdvanceTime: true, advanceTimeDelta: 5 });
    const later = vi.fn(async (_: { ref: string; expiresAt?: string }) => ({ content: [{ type: "text" as const, text: "あとで" }] }));
    const r = t.run({ later });
    await vi.waitFor(() => expect(t.calls("tasks/get").length).toBeGreaterThan(0));
    await vi.advanceTimersByTimeAsync(101_000);
    expect(text(await r)).toBe("あとで");
    expect(t.calls("tasks/cancel")).toHaveLength(0);
    const { ref, expiresAt } = later.mock.calls[0]![0];
    expect(Date.parse(expiresAt!)).toBeGreaterThan(Date.now());
    vi.useRealTimers();
    const w = t.d.tasks!.wait(t.p, ref, { signal: AbortSignal.timeout(5000) });
    Object.assign(t.task, { status: "completed", result: done });
    expect(text(await w)).toContain("できた");
  });

  it("hands over when the connection breaks, then says it cannot be reached", async () => {
    const t = await boot(era);
    const later = vi.fn(async (_: { ref: string }) => ({ content: [{ type: "text" as const, text: "あとで" }] }));
    const r = t.run({ later });
    await vi.waitFor(() => expect(t.calls("tasks/get").length).toBeGreaterThan(0));
    t.setDown(true);
    expect(text(await r)).toBe("あとで");
    const { ref } = later.mock.calls[0]![0];
    await expect(t.d.tasks!.wait(t.p, ref, { signal: AbortSignal.timeout(5000) })).rejects.toThrow("「工場」：");
    t.setDown(false);
    Object.assign(t.task, { status: "completed", result: done });
    expect(text(await t.d.tasks!.wait(t.p, ref, { signal: AbortSignal.timeout(5000) }))).toContain("できた");
  });

  it("reports failure and cancellation as results", async () => {
    const t = await boot(era);
    Object.assign(t.task, { status: "failed", statusMessage: "材料がない", error: { code: -32000, message: "材料がない" } });
    const r = await t.run();
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("材料がない");
    Object.assign(t.task, { status: "cancelled" });
    expect(text(await t.run())).toContain("取り消されました");
  });

  it("asks the server to stop when the run is stopped", async () => {
    const t = await boot(era);
    const ac = new AbortController();
    const r = t.run({ signal: ac.signal });
    await vi.waitFor(() => expect(t.calls("tasks/get").length).toBeGreaterThan(0));
    ac.abort();
    await expect(r).rejects.toThrow();
    await vi.waitFor(() => expect(t.calls("tasks/cancel")).toHaveLength(1));
  });

  it("takes an immediate answer as it is", async () => {
    const t = await boot(era, { immediate: true });
    expect(text(await t.run())).toContain("すぐ");
  });
});

it("answers questions asked during the work, and does not ask twice", async () => {
  const t = await boot("2026");
  Object.assign(t.task, { status: "input_required", inputRequests: { q: { method: "elicitation/create", params: { mode: "form", message: "色は？", requestedSchema: { type: "object", properties: { c: { type: "string" } } } } } } });
  const ask = vi.fn(async () => ({ action: "accept" as const, values: { c: "赤" } }));
  const r = t.run({ ask });
  await vi.waitFor(() => expect(t.calls("tasks/update")).toHaveLength(1));
  expect(t.calls("tasks/update")[0]!.params.inputResponses.q).toMatchObject({ action: "accept", content: { c: "赤" } });
  Object.assign(t.task, { status: "completed", result: done });
  expect(text(await r)).toContain("できた");
  expect(ask).toHaveBeenCalledTimes(1);
});

it("gives up instead of waiting forever when it cannot answer", async () => {
  const t = await boot("2026");
  Object.assign(t.task, { status: "input_required", inputRequests: { q: { method: "sampling/createMessage", params: { messages: [{ role: "user", content: { type: "text", text: "x" } }], maxTokens: 10 } } } });
  const r = await t.run({ generate: async () => undefined });
  expect(r.isError).toBe(true);
  expect(text(r)).toContain("許可されませんでした");
  await vi.waitFor(() => expect(t.calls("tasks/cancel")).toHaveLength(1));
});

it("does not ask for a task when the 2025 tool forbids it", async () => {
  const t = await boot("2025", { support: "forbidden" });
  expect(text(await t.run())).toContain("すぐ");
  expect(t.calls("tools/call")[0]!.params.task).toBeUndefined();
});

it("does not call it a failure when the answer cannot be read", async () => {
  const t = await boot("2026");
  t.task.status = "odd";
  const r = await t.run();
  expect(text(r)).toContain("続いているかもしれません");
});

it("answers a question asked before an answer that has a fixed shape", async () => {
  const t = await boot("2026", { immediate: true, askFirst: true });
  await t.d.discover(t.p, AbortSignal.timeout(5000));
  const ask = vi.fn(async () => ({ action: "accept" as const, values: { c: "赤" } }));
  // 道具の一覧を読んだ後は、SDK が結果の形を知っている
  expect(text(await t.run({ ask }))).toContain("すぐ");
  expect(ask).toHaveBeenCalledTimes(1);
});

it("answers a question a 2025 task asks", async () => {
  const t = await boot("2025");
  const ask = vi.fn(async () => ({ action: "accept" as const, values: { c: "青" } }));
  t.task.status = "input_required";
  const r = t.run({ ask });
  expect(text(await r)).toContain("青でできた");
  expect(ask).toHaveBeenCalledTimes(1);
});
