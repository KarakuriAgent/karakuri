import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { completeModel } from "../src/stream.js";

const sent: { body: any; headers: IncomingHttpHeaders }[] = [];
const server = createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    sent.push({ body: JSON.parse(raw), headers: req.headers });
    res.writeHead(400, { "content-type": "application/json" }).end("{}");
  });
});
beforeAll(() => new Promise<void>((r) => server.listen(0, "127.0.0.1", r)));
afterAll(() => void server.close());

async function send(id: string, reasoning?: "minimal" | "high" | "xhigh", extra: { compat?: object; official?: boolean } = {}) {
  const local = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const real = globalThis.fetch;
  // 公式の宛先は、手元のサーバーに差し替える
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation((url, init) => real(String(url).replace("https://api.anthropic.com", local), init));
  try {
    await completeModel(
      { id, name: id, api: "anthropic-messages", provider: "anthropic", baseUrl: extra.official ? "https://api.anthropic.com" : local, reasoning: true, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 64000, ...(extra.compat ? { compat: extra.compat as never } : {}) },
      { messages: [{ role: "user", content: "hi", timestamp: 0 }] },
      { apiKey: "k", temperature: 0.5, maxRetries: 0, ...(reasoning ? { reasoning } : {}) },
    );
  } finally {
    spy.mockRestore();
  }
  return sent.at(-1)!;
}

describe("streamModel", () => {
  it("sends effort instead of a token budget to newer Claude models", async () => {
    for (const id of ["claude-opus-5-5", "anthropic/claude-opus-5.5", "claude-sonnet-5-20260101", "claude-opus-4-8", "claude-haiku-5-5"]) {
      const { body } = await send(id, "xhigh");
      expect(body.thinking, id).toEqual({ type: "adaptive", display: "summarized" });
      expect(body.output_config, id).toEqual({ effort: "xhigh" });
      expect(body.temperature, id).toBeUndefined();
    }
    expect((await send("claude-opus-5-5", "minimal")).body.output_config).toEqual({ effort: "low" });
  });

  it("turns thinking off where allowed, and makes it shallow elsewhere", async () => {
    for (const id of ["claude-opus-5", "claude-sonnet-5", "claude-opus-4-8", "claude-haiku-5-5"]) expect((await send(id)).body.thinking, id).toEqual({ type: "disabled" });
    for (const id of ["claude-opus-5-5", "claude-sonnet-5-5", "claude-fable-5", "claude-fable-5-2"]) {
      const { body } = await send(id);
      expect(body.thinking.type, id).toBe("adaptive");
      expect(body.output_config, id).toEqual({ effort: "low" });
    }
  });

  it("follows what the API reported, and leaves older models alone", async () => {
    expect((await send("claude-next", "high", { compat: { adaptiveThinkingOnly: true } })).body.thinking.type).toBe("adaptive");
    const old = await send("claude-haiku-4-5-20251001", "high");
    expect(old.body.thinking.type).toBe("enabled");
    expect((await send("claude-haiku-4-5")).body.temperature).toBe(0.5);
  });

  it("asks the official API to drop thinking that no longer matches a shortened history", async () => {
    const { body, headers } = await send("claude-opus-5-5", "high", { official: true });
    expect(body.thinking.block_binding).toEqual({ prefix_mismatch_behavior: "drop_block" });
    expect(headers["anthropic-beta"]).toContain("thinking-binding-controls-2026-08-01");
    expect((await send("claude-opus-5", "high", { official: true })).body.thinking.block_binding).toBeUndefined();
  });
});
