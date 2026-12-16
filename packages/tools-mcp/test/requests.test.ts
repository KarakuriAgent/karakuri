import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createMcpHandler, inputRequired, McpServer, UrlElicitationRequiredError, WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/server";
import type { AgentToolContext, QuestionAnswer, ToolContext, ToolProviderRuntime } from "@karakuri/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mcpHttpTools } from "../src/index.js";

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0).reverse()) await c();
});

const FORM = {
  mode: "form" as const,
  message: "どこに送る？",
  requestedSchema: {
    type: "object" as const,
    properties: {
      name: { type: "string" as const, title: "名前", minLength: 1 },
      mail: { type: "string" as const, format: "email" as const },
      count: { type: "integer" as const, minimum: 1, default: 2 },
      ok: { type: "boolean" as const, default: true },
      size: { type: "string" as const, enum: ["s", "l"] },
      color: { type: "string" as const, oneOf: [{ const: "r", title: "赤" }] },
      tags: { type: "array" as const, items: { anyOf: [{ const: "a", title: "甲" }] }, maxItems: 1 },
    },
    required: ["name"],
  },
};
const PAGE = { mode: "url" as const, message: "支払って", elicitationId: "e1", url: "https://pay.example.com/x" };
const SAMPLE = { systemPrompt: "短く", messages: [{ role: "user" as const, content: { type: "text" as const, text: "要約して" } }], maxTokens: 50 };
const text = (v: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(v) }] });

function make(legacy: boolean) {
  const s = new McpServer({ name: "t", version: "1" });
  const tool = (name: string, old: () => Promise<unknown>, req: any) =>
    s.registerTool(name, { description: name }, async (c: any) => {
      if (legacy) return text(await old());
      const got = c.mcpReq.inputResponses?.q;
      return got ? text(got) : inputRequired({ inputRequests: { q: req } });
    });
  tool("form", () => s.server.elicitInput(FORM), { method: "elicitation/create", params: FORM });
  tool("page", () => s.server.elicitInput(PAGE), { method: "elicitation/create", params: PAGE });
  tool("model", () => s.server.createMessage(SAMPLE), { method: "sampling/createMessage", params: SAMPLE });
  s.registerTool("forever", { description: "聞き続ける" }, async () => inputRequired({ inputRequests: { q: { method: "elicitation/create", params: PAGE } as any } }));
  let opened = 0;
  s.registerTool("gate", { description: "先に URL" }, async () => {
    if (!opened++) throw new UrlElicitationRequiredError([PAGE]);
    return text("入れた");
  });
  return s;
}

async function connect(era: "2026" | "2025") {
  const h = createMcpHandler(() => make(false), { legacy: "reject" });
  const sessions = new Map<string, WebStandardStreamableHTTPServerTransport>();
  const old = async (r: Request) => {
    const id = r.headers.get("mcp-session-id");
    if (id) return sessions.get(id)!.handleRequest(r);
    const t = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: () => crypto.randomUUID(), onsessioninitialized: (x) => void sessions.set(x, t) });
    await make(true).connect(t);
    return t.handleRequest(r);
  };
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    const r = await (era === "2026" ? h.fetch : old)(new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers: req.headers as Record<string, string>, ...(body.length ? { body } : {}) }));
    res.writeHead(r.status, Object.fromEntries(r.headers));
    try {
      if (r.body) for await (const c of r.body as unknown as AsyncIterable<Uint8Array>) res.write(c);
    } catch {}
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))));
  const d = mcpHttpTools();
  closers.push(() => d.close!("x"));
  const config = d.parseConfig({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, auth: "none" });
  const p: ToolProviderRuntime = { id: "x", name: "経理", config, secret: async () => undefined, setInternalSecret: async () => true };
  return (tool: string, by: Pick<ToolContext, "ask" | "generate" | "signal">) =>
    d.execute(p, tool, {}, { runId: "r", sessionId: "s", callId: "c", agentId: "a", settings: {}, agentSecret: async () => undefined, ...by } as ToolContext & AgentToolContext);
}
const textOf = (r: { content: { type: string; text?: string }[] }) => r.content.map((c) => c.text).join("\n");

describe.each(["2026", "2025"] as const)("requests from a %s server", (era) => {
  it("asks with a form and returns the answer to the server", async () => {
    const run = await connect(era);
    const ask = vi.fn(async (): Promise<QuestionAnswer> => ({ action: "accept", values: { name: "花", count: 3 } }));
    const r = await run("form", { ask });
    expect(textOf(r)).toContain('"content":{"name":"花","count":3}');
    expect((ask.mock.calls as any)[0][0]).toEqual({
      type: "form",
      message: "どこに送る？",
      fields: [
        { name: "name", label: "名前", required: true, type: "text", minLength: 1 },
        { name: "mail", label: "mail", required: false, type: "text", format: "email" },
        { name: "count", label: "count", required: false, type: "number", integer: true, min: 1, default: 2 },
        { name: "ok", label: "ok", required: false, type: "boolean", default: true },
        { name: "size", label: "size", required: false, type: "select", options: [{ value: "s", label: "s" }, { value: "l", label: "l" }] },
        { name: "color", label: "color", required: false, type: "select", options: [{ value: "r", label: "赤" }] },
        { name: "tags", label: "tags", required: false, type: "multi", options: [{ value: "a", label: "甲" }], maxItems: 1 },
      ],
    });
  });

  it("passes a page and a refusal", async () => {
    const run = await connect(era);
    const ask = vi.fn(async (): Promise<QuestionAnswer> => ({ action: "decline" }));
    expect(textOf(await run("page", { ask }))).toContain('"action":"decline"');
    expect((ask.mock.calls as any)[0][0]).toEqual({ type: "url", message: "支払って", url: PAGE.url });
  });

  it("lends the model only when allowed", async () => {
    const run = await connect(era);
    const generate = vi.fn(async () => ({ text: "短い", model: "m", truncated: false }));
    expect(textOf(await run("model", { generate }))).toContain("短い");
    expect((generate.mock.calls as any)[0][0]).toEqual({ system: "短く", maxTokens: 50, messages: [{ role: "user", text: "要約して" }] });
    expect(await run("model", { generate: async () => undefined })).toMatchObject({ isError: true });
  });

  it("fails without someone to ask", async () => {
    const run = await connect(era);
    expect(await run("form", {})).toMatchObject({ isError: true });
  });
});

describe("requests", () => {
  it("stops a server that never stops asking", async () => {
    const run = await connect("2026");
    const ask = vi.fn(async (): Promise<QuestionAnswer> => ({ action: "accept" }));
    expect(await run("forever", { ask })).toMatchObject({ isError: true });
    expect(ask.mock.calls.length).toBeLessThanOrEqual(11);
  });

  it("opens the page an older server demands first, then calls again", async () => {
    const run = await connect("2025");
    const ask = vi.fn(async (): Promise<QuestionAnswer> => ({ action: "accept" }));
    expect(textOf(await run("gate", { ask }))).toContain("入れた");
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("refuses rather than guess between two calls of an older server", async () => {
    const run = await connect("2025");
    let release!: (a: QuestionAnswer) => void;
    const first = vi.fn(() => new Promise<QuestionAnswer>((r) => (release = r)));
    const a = run("form", { ask: first });
    await vi.waitFor(() => expect(first).toHaveBeenCalled());
    const second = vi.fn(async (): Promise<QuestionAnswer> => ({ action: "accept" }));
    expect(await run("form", { ask: second })).toMatchObject({ isError: true });
    expect(second).not.toHaveBeenCalled();
    expect(first).toHaveBeenCalledTimes(1);
    release({ action: "decline" });
    expect(textOf(await a)).toContain("decline");
  });

  it("does not give a late question of an aborted call to the next one", async () => {
    const run = await connect("2025");
    const ac = new AbortController();
    const first = vi.fn(() => new Promise<QuestionAnswer>(() => {}));
    const a = run("form", { ask: first, signal: ac.signal }).catch(() => "aborted");
    await vi.waitFor(() => expect(first).toHaveBeenCalled());
    ac.abort();
    expect(await a).toBe("aborted");
    const second = vi.fn(async (): Promise<QuestionAnswer> => ({ action: "accept" }));
    expect(await run("form", { ask: second })).toMatchObject({ isError: true });
    expect(second).not.toHaveBeenCalled();
  });
});
