import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fauxAssistantMessage, fauxText, fauxThinking, registerFauxProvider, type FauxProviderRegistration } from "@mariozechner/pi-ai";
import { createMemoryStores } from "@karakuri/store-memory";
import { PiModelCatalog } from "@karakuri/engine-pi";
import { createApp } from "../src/app.js";
import { createContainer } from "../src/container.js";
import { SESSION_COOKIE } from "../src/auth/oidc.js";
import { MemoryAuthSessionStore } from "../src/auth/sessions.js";
import type { ServerConfig } from "../src/config.js";

const ORIGIN = "http://karakuri.test";
const silent = { debug() {}, info() {}, warn() {}, error() {} };

const cfg: ServerConfig = {
  host: "127.0.0.1",
  port: 0,
  dataDir: "/nonexistent",
  dbPath: ":memory:",
  logLevel: "error",
  secretKey: Buffer.alloc(32),
  publicUrls: [ORIGIN],
  oidc: { issuer: "http://idp.invalid", clientId: "x", scopes: "openid email", allowedEmails: ["me@example.com"], sessionTtlMs: 3600_000, allowInsecure: true },
  webDir: "/nonexistent",
  localProviders: [],
};

function setup(fetchFn?: typeof fetch) {
  const authSessions = new MemoryAuthSessionStore();
  const c = createContainer(cfg, { stores: createMemoryStores(), authSessions, logger: silent, catalog: new PiModelCatalog(fetchFn) });
  const app = createApp({ config: c.config, chat: c.chat, bots: c.bots, memory: c.memory, tools: c.tools, skills: c.skills, approvals: c.approvals, questions: c.questions, apps: c.apps, subscriptions: c.subscriptions, schedules: c.schedules, notifications: c.notifications, hub: c.hub, logger: silent, auth: c.auth, version: "test" });
  // ログイン済みのセッションを直接作る（OIDC のフローは oidc.test.ts で確認）
  const login = authSessions.create({ sub: "u1", email: "me@example.com" }, 3600_000);
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const { token } = await login;
    const res = await app.request(path, {
      method,
      headers: { cookie: `${SESSION_COOKIE}=${token}`, origin: ORIGIN, "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: any;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = text;
    }
    return { status: res.status, json, text };
  };
  return { c, app, call };
}

describe("karakuri API (faux provider)", () => {
  let faux: FauxProviderRegistration;

  beforeEach(() => {
    faux = registerFauxProvider({ api: "faux-test", provider: "faux", models: [{ id: "faux-1", reasoning: true }], tokensPerSecond: 100000 });
  });
  afterEach(() => faux.unregister());

  async function configure(call: ReturnType<typeof setup>["call"]) {
    expect((await call("POST", "/v1/providers", { id: "faux", kind: "faux-test", baseUrl: "http://faux.invalid" })).status).toBe(201);
    const m = await call("POST", "/v1/models", { providerId: "faux", modelId: "faux-1", contextWindow: 8000, maxTokens: 1000, reasoning: true });
    expect(m.status).toBe(201);
    expect(m.json.id).toBe("faux/faux-1");
    const a = await call("POST", "/v1/agents", { id: "test", name: "Test", modelId: "faux/faux-1", systemPrompt: "be nice", thinkingLevel: "low" });
    expect(a.status).toBe(201);
  }

  it("401 without session, health is public", async () => {
    const { app } = setup();
    expect((await app.request("/v1/settings")).status).toBe(401);
    expect((await app.request("/v1/settings", { headers: { cookie: `${SESSION_COOKIE}=forged` } })).status).toBe(401);
    expect((await app.request("/healthz")).status).toBe(200);
  });

  it("rejects cross-origin state changes (CSRF)", async () => {
    const { call } = setup();
    expect((await call("GET", "/v1/settings", undefined, { origin: "https://evil.example" })).status).toBe(200);
    expect((await call("PUT", "/v1/settings", {}, { origin: "https://evil.example" })).status).toBe(403);
    expect((await call("PUT", "/v1/settings", {})).status).toBe(200);
  });

  it("configures everything via API and chats (JSON)", async () => {
    const { call } = setup();
    await configure(call);

    // 最初のエージェントが既定になる
    expect((await call("GET", "/v1/settings")).json.defaultAgentId).toBe("test");

    faux.setResponses([
      (ctx) => {
        expect(ctx.systemPrompt).toMatch(/^be nice\n\n# メッセージの形式/);
        return fauxAssistantMessage([fauxThinking("hmm"), fauxText("こんにちは！")]);
      },
      (ctx) => {
        // 2 ターン目は履歴が復元されている
        expect(ctx.messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
        return fauxAssistantMessage("覚えてます");
      },
    ]);

    const s = await call("POST", "/v1/sessions", {});
    expect(s.status).toBe(201);
    const sid = s.json.id;

    const r1 = await call("POST", `/v1/sessions/${sid}/messages`, { text: "やあ" });
    expect(r1.status).toBe(200);
    expect(r1.json.status).toBe("completed");
    expect(r1.json.messages).toHaveLength(1);
    expect(r1.json.messages[0].parts).toEqual([
      { type: "thinking", text: "hmm" },
      { type: "text", text: "こんにちは！" },
    ]);

    const r2 = await call("POST", `/v1/sessions/${sid}/messages`, { text: "覚えてる？" });
    expect(r2.json.messages[0].parts[0].text).toBe("覚えてます");

    const hist = await call("GET", `/v1/sessions/${sid}/messages`);
    expect(hist.json.map((m: any) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(hist.json[1].native.engine).toBe("pi");
    expect((await call("GET", `/v1/sessions/${sid}`)).json.title).toBe("やあ");
  });

  it("streams SSE events", async () => {
    const { call } = setup();
    await configure(call);
    faux.setResponses([fauxAssistantMessage("ストリーミング応答です")]);
    const sid = (await call("POST", "/v1/sessions", { agentId: "test" })).json.id;

    const r = await call("POST", `/v1/sessions/${sid}/messages`, { text: "hi" }, { accept: "text/event-stream" });
    expect(r.status).toBe(200);
    const events = [...r.text.matchAll(/^event: (.+)$/gm)].map((m) => m[1]);
    expect(events[0]).toBe("run.started");
    expect(events).toContain("message.started");
    expect(events).toContain("text.delta");
    expect(events).toContain("message.completed");
    expect(events.at(-1)).toBe("run.completed");
    const deltas = [...r.text.matchAll(/^data: (.+)$/gm)]
      .map((m) => JSON.parse(m[1]!))
      .filter((e) => e.type === "text.delta")
      .map((e) => e.delta)
      .join("");
    expect(deltas).toBe("ストリーミング応答です");
  });

  it("reports provider errors as run.failed and keeps the session usable", async () => {
    const { call } = setup();
    await configure(call);
    faux.setResponses([fauxAssistantMessage("", { stopReason: "error", errorMessage: "boom" }), fauxAssistantMessage("復帰")]);
    const sid = (await call("POST", "/v1/sessions", {})).json.id;
    const r1 = await call("POST", `/v1/sessions/${sid}/messages`, { text: "a" });
    expect(r1.json.status).toBe("failed");
    expect(r1.json.error).toBe("boom");
    const r2 = await call("POST", `/v1/sessions/${sid}/messages`, { text: "b" });
    expect(r2.json.status).toBe("completed");
  });

  it("rejects concurrent runs on the same session", async () => {
    const { call, c } = setup();
    await configure(call);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    faux.setResponses([
      async () => {
        await gate;
        return fauxAssistantMessage("done");
      },
    ]);
    const sid = (await call("POST", "/v1/sessions", {})).json.id;
    const first = await c.chat.send(sid, { text: "1" });
    const second = await call("POST", `/v1/sessions/${sid}/messages`, { text: "2" });
    expect(second.status).toBe(409);
    expect(second.json.error.code).toBe("busy");
    release();
    await first.done;
    expect((await call("GET", `/v1/sessions/${sid}`)).json.activeRunId).toBeNull();
  });

  it("guards referential integrity", async () => {
    const { call } = setup();
    await configure(call);
    expect((await call("DELETE", "/v1/providers/faux")).status).toBe(409);
    expect((await call("DELETE", "/v1/models/faux/faux-1")).status).toBe(409);
    expect((await call("POST", "/v1/agents", { id: "x", name: "x", modelId: "nope" })).status).toBe(404);
    expect((await call("POST", "/v1/providers", { id: "bad id!", kind: "x", baseUrl: "http://x" })).status).toBe(400);
  });

  it("stores secrets without exposing them", async () => {
    const { call, c } = setup();
    await configure(call);
    expect((await call("PUT", "/v1/providers/faux/secret", { apiKey: "sk-secret" })).status).toBe(204);
    const p = await call("GET", "/v1/providers/faux");
    expect(p.json.hasApiKey).toBe(true);
    expect(p.text).not.toContain("sk-secret");
    expect(await c.stores.secrets.get("provider:faux")).toBe("sk-secret");
  });
});

describe("model discovery & local seeding", () => {
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    if (u === "http://127.0.0.1:8000/v1/models") {
      const auth = new Headers(init?.headers).get("authorization");
      if (auth !== "Bearer omlx-key") return new Response("unauthorized", { status: 401 });
      return Response.json({ data: [{ id: "Qwen4-35B-A3B-UD-Q4_K_M" }] });
    }
    throw new Error("ECONNREFUSED");
  }) as typeof fetch;

  it("auto-registers a reachable local server, models appear after the key is set", async () => {
    const { c, call } = setup(fakeFetch);
    const { LocalProviderSeeder } = await import("@karakuri/core");
    const seeder = new LocalProviderSeeder(c.stores, c.config, silent, fakeFetch);
    const candidates = [
      { id: "omlx", kind: "openai-completions", baseUrl: "http://127.0.0.1:8000/v1", apiKeyEnv: "OMLX_API_KEY_UNSET", modelDefaults: { contextWindow: 32768 } },
      { id: "ollama", kind: "openai-completions", baseUrl: "http://127.0.0.1:11434/v1" },
    ];
    await seeder.run(candidates);

    const providers = (await call("GET", "/v1/providers")).json;
    expect(providers.map((p: any) => p.id)).toEqual(["omlx"]); // ollama は応答なし
    expect((await call("GET", "/v1/models")).json).toEqual([]); // キー未設定で 401

    await call("PUT", "/v1/providers/omlx/secret", { apiKey: "omlx-key" });
    const d = await call("POST", "/v1/providers/omlx/discover", { register: "all" });
    expect(d.status).toBe(200);
    const models = (await call("GET", "/v1/models")).json;
    expect(models[0].id).toBe("omlx/Qwen4-35B-A3B-UD-Q4_K_M");
    expect(models[0].contextWindow).toBe(32768);

    // 再起動相当: default エージェントが作られる
    await seeder.run(candidates);
    expect((await call("GET", "/v1/agents")).json[0].id).toBe("default");

    // 削除したら再登録しない
    // チャット用エージェントは消せないので、別のモデルに向けてから削除する
    expect((await call("DELETE", "/v1/agents/default")).status).toBe(409);
    await call("POST", "/v1/providers", { id: "other", kind: "x", baseUrl: "http://other.invalid" });
    await call("POST", "/v1/models", { providerId: "other", modelId: "m", contextWindow: 1000, maxTokens: 100 });
    expect((await call("PUT", "/v1/agents/default", { name: "Default", modelId: "other/m" })).json.kind).toBe("chat");
    await call("DELETE", "/v1/models/omlx/Qwen4-35B-A3B-UD-Q4_K_M");
    await call("DELETE", "/v1/providers/omlx");
    await seeder.run(candidates);
    expect((await call("GET", "/v1/providers")).json.map((p: any) => p.id)).toEqual(["other"]);
  });

  it("reflects everything the provider reports when fetching again, and keeps the rest", async () => {
    let listed: any = { id: "qwen", owned_by: "omlx", max_model_len: 400000 };
    let status: any = { id: "qwen", model_type: "vlm", max_context_window: 393216, max_tokens: 32768, reasoning_levels: ["off", "low", "high", "xhigh"] };
    const fetchFn = (async (url: string | URL | Request) => {
      if (String(url).endsWith("/models")) return Response.json({ data: [listed] });
      return status ? Response.json({ models: [status] }) : new Response("not found", { status: 404 });
    }) as typeof fetch;
    const { call } = setup(fetchFn);
    await call("POST", "/v1/providers", { id: "omlx", kind: "openai-completions", baseUrl: "http://127.0.0.1:8000/v1" });
    const cost = { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 };
    await call("POST", "/v1/models", { providerId: "omlx", modelId: "qwen", name: "自分で付けた名前", contextWindow: 32768, maxTokens: 8192, cost });
    await call("POST", "/v1/agents", { id: "a", name: "a", modelId: "omlx/qwen", thinkingLevel: "high" });
    const model = async () => (await call("GET", "/v1/models/omlx/qwen")).json;
    const refetch = () => call("POST", "/v1/providers/omlx/discover", { register: "all" });

    // 登録しなければ、候補を返すだけ
    expect((await call("POST", "/v1/providers/omlx/discover", {})).json.models[0]).toMatchObject({ registered: true, contextWindow: 393216 });
    expect((await model()).contextWindow).toBe(32768);

    await refetch();
    expect(await model()).toMatchObject({
      name: "自分で付けた名前", // 返ってこない項目は残す
      cost,
      contextWindow: 393216,
      maxTokens: 32768,
      input: ["text", "image"],
      reasoning: true,
      thinking: { control: "effort", levels: { off: "none", minimal: null, low: "low", medium: null, high: "high", xhigh: "xhigh" } },
    });

    // 詳しい情報が取れないときは、前の値を消さない
    status = undefined;
    listed = { id: "qwen", owned_by: "omlx", max_model_len: 200000 };
    await refetch();
    expect(await model()).toMatchObject({ contextWindow: 200000, maxTokens: 32768, thinking: { control: "effort" } });

    // 思考がないと返ってきたら外す
    status = { id: "qwen", model_type: "llm", reasoning_levels: [] };
    await refetch();
    const m = await model();
    expect(m).toMatchObject({ reasoning: false, input: ["text"] });
    expect(m.thinking).toBeUndefined();
    expect((await call("GET", "/v1/agents/a")).json.thinkingLevel).toBe("high");
  });

  it("creates providers from the pi-ai catalog", async () => {
    let status = 200;
    const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe("https://api.anthropic.com/v1/models?limit=1000");
      if (status !== 200) return new Response("", { status });
      expect(new Headers(init?.headers).get("x-api-key")).toBe("sk-test");
      return Response.json({ data: [{ type: "model", id: "claude-opus-5-5", display_name: "Claude Opus 5.5", max_input_tokens: 1000000, max_tokens: 128000 }, { type: "model", id: "claude-haiku-4-5" }, { type: "model", id: "claude-next" }], has_more: false });
    }) as typeof fetch;
    const { call } = setup(fetchFn);
    const r = await call("POST", "/v1/providers/from-catalog", { catalog: "anthropic" });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ id: "anthropic", kind: "anthropic-messages", baseUrl: "https://api.anthropic.com", apiKeyEnv: "ANTHROPIC_API_KEY" });
    await call("PUT", "/v1/providers/anthropic/secret", { apiKey: "sk-test" });
    const d = await call("POST", "/v1/providers/anthropic/discover", { register: ["claude-opus-5-5", "claude-next"] });
    expect(d.json.warning).toBeUndefined();
    expect(d.json.models.map((m: any) => [m.modelId, m.registered, m.contextWindow])).toEqual([
      ["claude-opus-5-5", true, 1000000],
      ["claude-haiku-4-5", false, 200000], // API にない項目は組み込みカタログで補う
      ["claude-next", true, 32768],
    ]);
    expect(d.json.models[1].cost.input).toBeGreaterThan(0);
    expect(d.json.models.map((m: any) => m.contextGuessed)).toEqual([undefined, undefined, true]);
    expect((await call("GET", "/v1/models/anthropic/claude-next")).json.contextGuessed).toBeUndefined();

    // 取れないときは、理由を添えて組み込みカタログで代える
    status = 401;
    const f = await call("POST", "/v1/providers/anthropic/discover", {});
    expect(f.status).toBe(200);
    expect(f.json.warning).toContain("HTTP 401");
    expect(f.json.models.some((m: any) => m.modelId === "claude-haiku-4-5")).toBe(true);
  });
});
