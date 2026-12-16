import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createMcpHandler, McpServer, WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/server";
import type { ToolProviderRuntime } from "@karakuri/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mcpHttpTools } from "../src/index.js";

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0).reverse()) await c();
});

async function boot(era: "2026" | "2025", o: { subscribe?: boolean } = {}) {
  const live: McpServer[] = [];
  const subscribed: string[] = [];
  const make = () => {
    const s = new McpServer({ name: "t", version: "1" }, { capabilities: { resources: o.subscribe === false ? {} : { subscribe: true }, tools: { listChanged: true } } });
    s.registerResource("資料", "doc://1", { description: "x" }, async (uri) => ({ contents: [{ uri: uri.href, text: "中身" }] }));
    s.registerTool("echo", { description: "x" }, async () => ({ content: [] }));
    if (era === "2025") {
      s.server.setRequestHandler("resources/subscribe", (r) => (subscribed.push(r.params.uri), {}));
      s.server.setRequestHandler("resources/unsubscribe", (r) => (subscribed.splice(subscribed.indexOf(r.params.uri), 1), {}));
    }
    live.push(s);
    return s;
  };
  const h = createMcpHandler(make, { legacy: "reject" });
  const sessions = new Map<string, WebStandardStreamableHTTPServerTransport>();
  const old = async (r: Request) => {
    const id = r.headers.get("mcp-session-id");
    if (id) return sessions.get(id)?.handleRequest(r) ?? new Response("{}", { status: 404 });
    const t = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: () => crypto.randomUUID(), onsessioninitialized: (x) => void sessions.set(x, t) });
    await make().connect(t);
    return t.handleRequest(r);
  };
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    const ac = new AbortController();
    res.on("close", () => ac.abort());
    try {
      const r = await (era === "2026" ? h.fetch : old)(new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers: req.headers as Record<string, string>, ...(body.length ? { body } : {}), signal: ac.signal }));
      res.writeHead(r.status, Object.fromEntries(r.headers));
      res.flushHeaders();
      if (r.body) for await (const c of r.body as unknown as AsyncIterable<Uint8Array>) res.write(c);
    } catch {}
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const cut = () => server.closeAllConnections();
  closers.push(() => new Promise<void>((r) => (cut(), server.close(() => r()))));
  const d = mcpHttpTools();
  closers.push(() => d.close!("x"));
  const config = d.parseConfig({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, auth: "none" });
  const p: ToolProviderRuntime = { id: "x", name: "経理", config, secret: async () => undefined, setInternalSecret: async () => true };
  return {
    d, p, cut, subscribed,
    change: async (uri: string) => {
      if (era === "2026") return h.notify.resourceUpdated(uri);
      for (const s of live) await s.server.sendResourceUpdated({ uri }).catch(() => {});
    },
    toolsChanged: () => (era === "2026" ? h.notify.toolsChanged() : live.forEach((s) => s.sendToolListChanged())),
  };
}

describe.each(["2026", "2025"] as const)("watching a %s server", (era) => {
  it("reports changes until stopped", async () => {
    const t = await boot(era);
    expect(await t.d.watch!.resources(t.p)).toEqual([{ uri: "doc://1", name: "資料" }]);
    const ac = new AbortController();
    const ready = vi.fn();
    const updated = vi.fn();
    const run = t.d.watch!.run(t.p, ["doc://1"], { ready, updated }, ac.signal);
    await vi.waitFor(() => expect(ready).toHaveBeenCalledTimes(1));
    if (era === "2025") expect(t.subscribed).toEqual(["doc://1"]);
    // 線が用意できる前の知らせは失われるので、届くまで送る
    await vi.waitFor(async () => (await t.change("doc://1"), expect(updated).toHaveBeenCalledWith("doc://1")));
    ac.abort();
    await run;
    const n = updated.mock.calls.length;
    await t.change("doc://1");
    await new Promise((r) => setTimeout(r, 50));
    expect(updated).toHaveBeenCalledTimes(n);
    if (era === "2025") await vi.waitFor(() => expect(t.subscribed).toEqual([]));
  });

  it("returns when the provider is closed", async () => {
    const t = await boot(era);
    const ready = vi.fn();
    const run = t.d.watch!.run(t.p, ["doc://1"], { ready, updated: () => {} }, new AbortController().signal).then(() => "end", () => "end");
    await vi.waitFor(() => expect(ready).toHaveBeenCalled());
    await t.d.close!("x");
    expect(await run).toBe("end");
  });

  it("tells when the list of tools changed", async () => {
    const t = await boot(era);
    const changed = vi.fn();
    t.d.onToolsChanged!(changed);
    await t.d.watch!.resources(t.p); // 使うためにつないだものだけが受ける
    await vi.waitFor(() => (t.toolsChanged(), expect(changed).toHaveBeenCalledWith("x")));
  });
});

describe("watching", () => {
  it("ends when the stream is cut, so it can be opened again", async () => {
    const t = await boot("2026");
    const ready = vi.fn();
    const run = t.d.watch!.run(t.p, ["doc://1"], { ready, updated: () => {} }, new AbortController().signal).then(() => "end", () => "end");
    await vi.waitFor(() => expect(ready).toHaveBeenCalled());
    t.cut();
    expect(await run).toBe("end");
  });

  it("explains an older server that cannot tell", async () => {
    const t = await boot("2025", { subscribe: false });
    await expect(t.d.watch!.run(t.p, ["doc://1"], { ready: () => {}, updated: () => {} }, new AbortController().signal)).rejects.toThrow("対応していません");
  });
});
