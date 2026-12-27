import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invalid, type Stores, type ToolDriver, type ToolJob } from "@karakuri/core";
import { createMemoryStores } from "@karakuri/store-memory";
import { createApp } from "../src/app.js";
import { SESSION_COOKIE } from "../src/auth/oidc.js";
import { MemoryAuthSessionStore } from "../src/auth/sessions.js";
import { createContainer } from "../src/container.js";

const ORIGIN = "http://karakuri.test";
const silent = { debug() {}, info() {}, warn() {}, error() {} };

describe("per-bot tool settings", () => {
  let stores: Stores;
  let call: (method: string, path: string, body?: unknown) => Promise<{ status: number; json: any; text: string }>;
  let c: ReturnType<typeof createContainer>;
  const releaseAgent = vi.fn(async () => {});
  const job: ToolJob = { id: "job_1", command: "serve", cwd: "/w", status: "running", startedAt: "2026-01-01T00:00:00.000Z" };
  const driver: ToolDriver = {
    kind: "fake",
    label: "テスト",
    description: "",
    multiple: false,
    fields: [],
    parseConfig: (raw) => raw,
    discover: async () => [{ name: "act", description: "", inputSchema: { type: "object" } }],
    execute: async (_p, _t, _a, ctx) => ({ content: [{ type: "text", text: JSON.stringify([ctx.settings, await ctx.agentSecret("KEY"), ...(ctx.workDir ? [ctx.workDir] : [])]) }] }),
    binding: {
      parse: async (raw, agentId) => {
        if (raw.bad) throw invalid("だめな設定");
        return { dir: `/work/${agentId}`, ...raw };
      },
      secretNames: (s) => (s.secrets as string[] | undefined) ?? [],
      workDir: (s) => (typeof s.workDir === "string" ? s.workDir : undefined),
    },
    releaseAgent,
    jobs: {
      list: (id) => (id === "a" ? [job] : []),
      get: () => ({ ...job, output: "out" }),
      stop: async () => ({ ...job, status: "stopped" }),
    },
  };
  const bot = (tools?: any) => ({ name: "Bot", modelId: "m", ...(tools ? { tools } : {}) });
  const binding = (settings?: object) => [{ providerId: "fake", include: ["act"], ...(settings ? { settings } : {}) }];
  const settingsOf = async () => (await stores.agents.get("a"))?.tools[0]?.settings;

  beforeEach(async () => {
    releaseAgent.mockClear();
    stores = createMemoryStores();
    const authSessions = new MemoryAuthSessionStore();
    c = createContainer(
      {
        host: "127.0.0.1", port: 0, dataDir: "/nonexistent", dbPath: ":memory:", logLevel: "error", secretKey: Buffer.alloc(32), publicUrls: [ORIGIN],
        oidc: { issuer: "http://idp.invalid", clientId: "x", scopes: "openid email", allowedEmails: ["me@example.com"], sessionTtlMs: 3600_000, allowInsecure: true },
        webDir: "/nonexistent", localProviders: [],
      },
      { stores, authSessions, logger: silent, toolDrivers: [driver] },
    );
    await stores.providers.upsert({ id: "p", kind: "openai-completions", baseUrl: "http://127.0.0.1:1" });
    await stores.models.upsert({ id: "m", providerId: "p", modelId: "m", name: "m", contextWindow: 32768, maxTokens: 1000, reasoning: false, input: ["text"] });
    await c.tools.create({ id: "fake", kind: "fake", name: "fake" });
    await c.tools.refresh("fake");
    const app = createApp({ config: c.config, chat: c.chat, bots: c.bots, memory: c.memory, tools: c.tools, skills: c.skills, approvals: c.approvals, questions: c.questions, apps: c.apps, subscriptions: c.subscriptions, schedules: c.schedules, notifications: c.notifications, hub: c.hub, logger: silent, auth: c.auth, version: "test" });
    const { token } = await authSessions.create({ sub: "u1", email: "me@example.com" }, 3600_000);
    call = async (method, path, body) => {
      const r = await app.request(path, { method, headers: { origin: ORIGIN, cookie: `${SESSION_COOKIE}=${token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const text = await r.text();
      return { status: r.status, text, json: text.startsWith("{") || text.startsWith("[") ? JSON.parse(text) : undefined };
    };
  });

  it("fills in defaults, keeps settings when omitted, and refuses bad ones", async () => {
    await c.config.putAgent({ id: "a", ...bot(binding()), thinkingLevel: "off", systemPrompt: "", skills: [] }, { kind: "bot" });
    expect(await settingsOf()).toEqual({ dir: "/work/a" });
    const put = (tools?: any) => c.config.putAgent({ id: "a", ...bot(tools), thinkingLevel: "off", systemPrompt: "", skills: [] } as never, { kind: "bot" });
    await put(binding({ dir: "/x" }));
    await put(binding());
    expect(await settingsOf()).toEqual({ dir: "/x" });
    await put();
    expect(await settingsOf()).toEqual({ dir: "/x" });
    await expect(put(binding({ bad: true }))).rejects.toThrow("だめな設定");
    expect(await settingsOf()).toEqual({ dir: "/x" });
    expect(releaseAgent).not.toHaveBeenCalled();
    await put([]);
    expect(releaseAgent).toHaveBeenCalledExactlyOnceWith("a");
  });

  it("stores secrets apart from settings and removes them when no longer used", async () => {
    const put = (tools?: any) => c.config.putAgent({ id: "a", ...bot(tools), thinkingLevel: "off", systemPrompt: "", skills: [] } as never, { kind: "bot" });
    await put(binding({ secrets: ["KEY"] }));
    await expect(c.tools.setAgentSecret("a", "OTHER", "v")).rejects.toThrow();
    expect(await c.tools.agentSecrets("a")).toEqual([{ name: "KEY", saved: false }]);
    await c.tools.setAgentSecret("a", "KEY", "s3cret-value");
    expect(await c.tools.agentSecrets("a")).toEqual([{ name: "KEY", saved: true }]);
    expect(JSON.stringify(await stores.agents.list())).not.toContain("s3cret-value");
    const [spec] = await c.tools.collect((await stores.agents.get("a"))!);
    const r = await spec!.execute({}, { runId: "r", sessionId: "s", callId: "c" });
    expect((r.content[0] as { text: string }).text).toBe('[{"dir":"/work/a","secrets":["KEY"]},"s3cret-value"]');
    await put(binding({}));
    expect(await stores.secrets.has("agent:a:env:KEY")).toBe(false);
    await put(binding({ secrets: ["KEY"] }));
    await c.tools.setAgentSecret("a", "KEY", "again");
    await c.bots.deleteBot("a");
    expect(await stores.secrets.has("agent:a:env:KEY")).toBe(false);
    expect(releaseAgent).toHaveBeenCalledWith("a");
  });

  it("tells tools the bot's work folder", async () => {
    await c.config.putAgent({ id: "a", ...bot(binding({ workDir: "/w/a" })), thinkingLevel: "off", systemPrompt: "", skills: [] }, { kind: "bot" });
    const [spec] = await c.tools.collect((await stores.agents.get("a"))!);
    const r = await spec!.execute({}, { runId: "r", sessionId: "s", callId: "c" });
    expect(JSON.parse((r.content[0] as { text: string }).text).at(-1)).toBe("/w/a");
  });

  it("finishes logins and shows jobs with drivers replaced after startup", async () => {
    const finish = vi.fn(async (q: URLSearchParams) => (q.get("state") === "s" ? { providerId: "late" } : undefined));
    const late = (finishes: boolean): ToolDriver => ({
      ...driver,
      kind: "late",
      jobs: { ...driver.jobs!, list: () => [{ ...job, id: "job_late" }] },
      login: { status: async () => ({ state: "none" }), start: async () => ({ url: "https://x.example" }), finish: finishes ? finish : async () => undefined, logout: async () => {} },
    });
    c.tools.registerDriver(late(false));
    await c.tools.unregisterDriver("late");
    c.tools.registerDriver(late(true));
    await c.tools.create({ id: "late", kind: "late", name: "late" });
    expect(await c.tools.finishLogin(new URLSearchParams({ state: "s" }), "u")).toEqual({ providerId: "late" });
    expect((await c.tools.jobs("a")).map((j) => j.id)).toContain("job_late");
  });

  it("shows and stops background jobs of the bot only", async () => {
    for (const id of ["a", "b"]) await c.config.putAgent({ id, ...bot(binding()), thinkingLevel: "off", systemPrompt: "", skills: [] }, { kind: "bot" });
    expect((await call("GET", "/v1/bots/a/jobs")).json).toEqual([job]);
    expect((await call("GET", "/v1/bots/b/jobs")).json).toEqual([]);
    expect((await call("GET", "/v1/bots/a/jobs/job_1")).json).toMatchObject({ output: "out" });
    expect((await call("GET", "/v1/bots/b/jobs/job_1")).status).toBe(404);
    expect((await call("POST", "/v1/bots/b/jobs/job_1/stop")).status).toBe(404);
    expect((await call("POST", "/v1/bots/a/jobs/job_1/stop")).json.status).toBe("stopped");
    expect((await call("GET", "/v1/bots/none/jobs")).status).toBe(404);
  });

  it("serves the state of secrets but never their values", async () => {
    await c.config.putAgent({ id: "a", ...bot(binding({ secrets: ["KEY"] })), thinkingLevel: "off", systemPrompt: "", skills: [] }, { kind: "bot" });
    const r = await call("PUT", "/v1/agents/a/tool-secrets/KEY", { value: "s3cret-value" });
    expect(r.status).toBe(204);
    for (const p of ["/v1/agents/a/tool-secrets", "/v1/agents/a", "/v1/bots/a"]) {
      const got = await call("GET", p);
      expect(got.status).toBe(200);
      expect(got.text).not.toContain("s3cret-value");
    }
  });

  it("reads and writes the bot's work folder from the screen, and nothing outside it", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "karakuri-files-")));
    try {
      const put = (tools?: any) => c.config.putAgent({ id: "a", ...bot(tools), thinkingLevel: "off", systemPrompt: "", skills: [] } as never, { kind: "bot" });
      await put([]);
      expect((await call("GET", "/v1/agents/a/files")).status).toBe(404);
      await put(binding({ workDir: join(dir, "w") }));
      // 作業フォルダがまだなければ 404
      expect((await call("GET", "/v1/agents/a/files")).status).toBe(404);
      mkdirSync(join(dir, "w"));
      writeFileSync(join(dir, "secret.txt"), "outside");
      writeFileSync(join(dir, "w", ".env"), "TOKEN=x");
      expect((await call("GET", "/v1/agents/a/files")).json).toMatchObject({ root: join(dir, "w"), path: "", entries: [{ name: ".env", kind: "file", size: 7 }] });
      const got = await call("GET", "/v1/agents/a/files/content?path=.env");
      expect(got.text).toBe("TOKEN=x");
      expect((await call("GET", "/v1/agents/a/files/content?path=../secret.txt")).status).toBe(400);

      expect((await call("POST", "/v1/agents/a/files/folder", { path: "docs" })).status).toBe(201);
      // 本文はそのまま保存する（ここでは JSON の文字列として送っている）
      expect((await call("PUT", "/v1/agents/a/files/content?path=docs/a.md", "# hi")).status).toBe(200);
      expect(readFileSync(join(dir, "w", "docs", "a.md"), "utf8")).toBe('"# hi"');
      expect((await call("POST", "/v1/agents/a/files/move", { from: "docs/a.md", to: "b.md" })).json).toEqual({ path: "b.md" });
      expect((await call("DELETE", "/v1/agents/a/files?path=docs")).status).toBe(204);
      expect((await call("GET", "/v1/agents/a/files")).json.entries.map((e: any) => e.name)).toEqual([".env", "b.md"]);
      expect((await call("DELETE", "/v1/agents/a/files?path=")).status).toBe(400);
      expect((await call("GET", "/v1/agents/none/files")).status).toBe(404);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
