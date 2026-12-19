import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fauxAssistantMessage, fauxToolCall, registerFauxProvider, type FauxProviderRegistration } from "@mariozechner/pi-ai";
import { applyAssessment, decideToolAction, evaluatePolicy, parseVerdict, type Stores, type ToolAction, type ToolCondition, type ToolDriver, type ToolPolicy } from "@karakuri/core";
import { createMemoryStores } from "@karakuri/store-memory";
import { createSqliteStores, openDatabase } from "@karakuri/store-sqlite";
import { createApp } from "../src/app.js";
import { SESSION_COOKIE } from "../src/auth/oidc.js";
import { MemoryAuthSessionStore } from "../src/auth/sessions.js";
import type { ServerConfig } from "../src/config.js";
import { createContainer } from "../src/container.js";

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

const when = (arg: string, values: string | string[], op: ToolCondition["op"] = "is"): ToolCondition => ({ arg, op, values: [values].flat() });
const policy = (action: ToolAction, ...rules: [ToolAction, ...ToolCondition[]][]): ToolPolicy => ({ action, rules: rules.map(([a, ...w]) => ({ action: a, when: w })) });

describe("tool policy", () => {
  it("takes the strictest match regardless of order", () => {
    const p = policy("ask", ["deny", when("domain", "lock")], ["allow", when("domain", ["light", "lock"])]);
    for (const q of [p, { ...p, rules: [...p.rules].reverse() }]) {
      expect(evaluatePolicy(q, { domain: "light" })).toBe("allow");
      expect(evaluatePolicy(q, { domain: "lock" })).toBe("deny");
      expect(evaluatePolicy(q, { domain: "fan" })).toBe("ask");
    }
  });

  it("assumes the worst when a condition cannot be judged", () => {
    for (const args of [{}, undefined, "x", { id: null }, { id: [] }, { id: {} }, { id: ["light.a", {}] }]) {
      expect(evaluatePolicy(policy("allow", ["deny", when("id", "lock.*", "like")]), args)).toBe("deny");
      expect(evaluatePolicy(policy("allow", ["ask", when("id", "lock.*", "like")]), args)).toBe("ask");
      expect(evaluatePolicy(policy("ask", ["allow", when("id", "light.*", "like")]), args)).toBe("ask");
    }
    // 当てはまらないと分かっている条件があれば、rule ごと外れる
    expect(evaluatePolicy(policy("allow", ["deny", when("id", "x"), when("kind", "a")]), { kind: "b" })).toBe("allow");
    expect(evaluatePolicy(policy("allow", ["deny", when("constructor", "x")]), {})).toBe("deny");
  });

  it("does not let arrays or notation slip through", () => {
    const deny = policy("allow", ["deny", when("id", "lock.*", "like")]);
    for (const id of ["LOCK.front", " lock.front", "ｌｏｃｋ.front", ["light.a", "lock.front"]]) expect(evaluatePolicy(deny, { id })).toBe("deny");
    const allow = policy("ask", ["allow", when("id", "light.*", "like")]);
    expect(evaluatePolicy(allow, { id: ["light.a", "light.b"] })).toBe("allow");
    for (const id of [["light.a", "lock.front"], "LIGHT.a"]) expect(evaluatePolicy(allow, { id })).toBe("ask");
  });

  it("uses auto only to tighten when the two comparisons differ", () => {
    const rule: [ToolAction, ToolCondition] = ["auto", when("id", "light.*", "like")];
    expect(evaluatePolicy(policy("ask", rule), { id: "light.a" })).toBe("auto");
    for (const id of [["light.a", "lock.b"], "LIGHT.a"]) {
      expect(evaluatePolicy(policy("ask", rule), { id })).toBe("ask");
      expect(evaluatePolicy(policy("allow", rule), { id })).toBe("auto");
    }
  });

  it("matches wildcards, nested names and non-strings", () => {
    const hit = (pattern: string, s: string) => evaluatePolicy(policy("ask", ["allow", when("a", pattern, "like")]), { a: s }) === "allow";
    expect([hit("a*c", "abc"), hit("a*b*c", "a-b-c"), hit("*", ""), hit("ab*ba", "aba"), hit("a*b*b", "ab"), hit("a.c", "abc")]).toEqual([true, true, true, false, false, false]);
    expect(evaluatePolicy(policy("ask", ["allow", when("data.code", "1")]), { data: { code: 1 } })).toBe("allow");
    expect(evaluatePolicy(policy("ask", ["allow", when("data.code", "1")]), { "data.code": true })).toBe("ask");
  });

  it("lets a bot override anything but a common prohibition", () => {
    expect(decideToolAction({}, {})).toBe("auto");
    expect(decideToolAction({ defaultAction: "allow" }, {})).toBe("allow");
    expect(decideToolAction({ common: policy("ask"), bot: policy("allow") }, {})).toBe("allow");
    expect(decideToolAction({ common: policy("deny"), bot: policy("allow") }, {})).toBe("deny");
    expect(decideToolAction({ common: policy("allow"), bot: policy("deny") }, {})).toBe("deny");
  });

  it("lets a driver tighten or approve, but never lift a prohibition", () => {
    expect(applyAssessment("allow", { atLeast: "ask" })).toBe("ask");
    expect(applyAssessment("ask", { atLeast: "auto" })).toBe("ask");
    expect(applyAssessment("auto", { allow: true })).toBe("allow");
    expect(applyAssessment("ask", { allow: true })).toBe("allow");
    expect(applyAssessment("ask", { allow: true, atLeast: "deny" })).toBe("deny");
    expect(applyAssessment("deny", { allow: true })).toBe("deny");
    expect(applyAssessment("auto", {})).toBe("auto");
  });

  it("accepts only an explicit allow from the judge", () => {
    expect(parseVerdict('```json\n{"decision":"allow","reason":"読むだけ"}\n```')).toEqual({ allow: true, reason: "読むだけ" });
    for (const t of ["", "allow", '{"decision":"ALLOW"}', '{"decision":"ask","reason":"x"}', '{"decision":"deny"}', "{", '{"decision":"allow"} {"decision":"deny"}']) expect(parseVerdict(t).allow).toBe(false);
  });
});

describe.each([
  ["memory", () => createMemoryStores()],
  ["sqlite", () => createSqliteStores(openDatabase(":memory:"), Buffer.alloc(32))],
])("tool approval (%s)", (_name, makeStores: () => Stores) => {
  let faux: FauxProviderRegistration;
  let stores: Stores;
  let c: ReturnType<typeof createContainer>;
  let call: (method: string, path: string, body?: unknown) => Promise<{ status: number; json: any }>;
  const execute = vi.fn<ToolDriver["execute"]>();
  const driver: ToolDriver = {
    kind: "fake",
    label: "テスト",
    description: "",
    multiple: true,
    fields: [],
    timeoutMs: 100,
    parseConfig: (raw) => raw,
    discover: async () => ["act", "read"].map((name) => ({ name, description: `${name} の説明`, inputSchema: { type: "object", properties: { id: { type: "string" } } } })),
    execute,
    assess: (_t, args: any) => (args?.danger ? { atLeast: args.danger, reasons: ["危ない"] } : args?.known ? { allow: true } : undefined),
  };

  /** Bot の返答は順に、判定は judge に聞く（同じモデルを使うので、システムプロンプトで見分ける） */
  let judge: (input: any, modelId: string) => string | Promise<string>;
  let judged: any[];
  let explain: (ctx: any) => string | Promise<string>;
  const script = (...replies: any[]) => {
    const route = async (ctx: any, ...rest: any[]) => {
      if (ctx.systemPrompt?.includes("説明する係")) return fauxAssistantMessage(await explain(ctx));
      if (!ctx.systemPrompt?.includes("審査する係")) {
        const r = replies.shift() ?? fauxAssistantMessage("済み");
        return typeof r === "function" ? r(ctx) : r;
      }
      const t = ctx.messages[0].content;
      const input = JSON.parse(typeof t === "string" ? t : t[0].text);
      judged.push(input);
      return fauxAssistantMessage(await judge(input, rest.at(-1)?.id));
    };
    faux.setResponses(Array.from({ length: 80 }, () => route) as any);
  };
  const use = (...calls: [string, any?][]) => fauxAssistantMessage(calls.map(([n, a]) => fauxToolCall(`svc__${n}`, a ?? {})), { stopReason: "toolUse" });

  const boot = async () => {
    const authSessions = new MemoryAuthSessionStore();
    c = createContainer(cfg, { stores, authSessions, logger: silent, toolDrivers: [driver] });
    const app = createApp({ config: c.config, chat: c.chat, bots: c.bots, memory: c.memory, tools: c.tools, skills: c.skills, approvals: c.approvals, questions: c.questions, apps: c.apps, subscriptions: c.subscriptions, schedules: c.schedules, notifications: c.notifications, hub: c.hub, logger: silent, auth: c.auth, version: "test" });
    const { token } = await authSessions.create({ sub: "u1", email: "me@example.com" }, 3600_000);
    call = async (method, path, body) => {
      const res = await app.request(path, {
        method,
        headers: { cookie: `${SESSION_COOKIE}=${token}`, origin: ORIGIN, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const t = await res.text();
      return { status: res.status, json: t ? JSON.parse(t) : undefined };
    };
  };

  beforeEach(async () => {
    execute.mockReset().mockImplementation(async (_p, tool) => ({ content: [{ type: "text", text: `${tool} ok` }] }));
    judged = [];
    explain = () => '{"purpose":"頼まれた作業","effect":"動かす"}';
    judge = () => '{"decision":"allow","reason":"頼まれた範囲"}';
    faux = registerFauxProvider({ api: "faux-approval", provider: "faux", models: [{ id: "faux-1" }, { id: "faux-2" }], tokensPerSecond: 100000 });
    stores = makeStores();
    await boot();
    await call("POST", "/v1/providers", { id: "faux", kind: "faux-approval", baseUrl: "http://faux.invalid" });
    for (const modelId of ["faux-1", "faux-2"]) await call("POST", "/v1/models", { providerId: "faux", modelId, contextWindow: 50_000, maxTokens: 1000 });
    for (const id of ["chat", "alice"]) await call("POST", "/v1/agents", { id, name: id, modelId: "faux/faux-1", systemPrompt: `${id} の役割` });
    await call("POST", "/v1/tool-providers", { id: "svc", kind: "fake", name: "サービス" });
    await call("POST", "/v1/tool-providers/svc/refresh");
    await bot();
  });
  afterEach(() => faux.unregister());

  const bot = (policies?: Record<string, ToolPolicy>) =>
    call("PUT", "/v1/bots/alice", { name: "alice", modelId: "faux/faux-1", systemPrompt: "alice の役割", tools: [{ providerId: "svc", include: ["act", "read"], ...(policies ? { policies } : {}) }] });
  const common = (policies: Record<string, ToolPolicy>) => call("PUT", "/v1/tool-providers/svc", { policies });
  const send = (t: string) => call("POST", "/v1/bots/alice/chat/messages", { text: t });
  const history = async () => (await call("GET", "/v1/bots/alice/chat/messages")).json.messages as any[];
  const idle = () =>
    vi.waitFor(async () => {
      expect(await stores.inbox.listOpen()).toEqual([]);
      expect((await call("GET", "/v1/bots/alice/chat")).json.activeRunId).toBeNull();
    });
  const results = async () => (await history()).filter((m) => m.role === "tool").map((m) => m.parts[0]);
  const pending = (n = 1) =>
    vi.waitFor(async () => {
      const list = (await call("GET", "/v1/approvals")).json as any[];
      expect(list).toHaveLength(n);
      return list;
    });
  const decide = (id: string, decision: "approve" | "deny", note?: string) => call("POST", `/v1/approvals/${id}`, { decision, note });

  it("follows what the driver finds in the arguments", async () => {
    await common({ act: policy("allow"), read: policy("ask") });
    script(use(["act", { danger: "ask" }], ["read", { known: true }], ["act", { danger: "deny" }]));
    await send("やって");
    const [a] = await pending();
    expect(a).toMatchObject({ args: { danger: "ask" }, reasons: ["危ない"] });
    await decide(a.id, "approve");
    await idle();
    expect(execute.mock.calls.map((x) => x[2])).toEqual(expect.arrayContaining([{ known: true }, { danger: "ask" }]));
    expect(execute).toHaveBeenCalledTimes(2);
    expect((await results())[2]).toMatchObject({ isError: true, approval: { status: "blocked" } });
  });

  it("adds a summary to the card without waiting for it", async () => {
    await common({ act: policy("ask") });
    let seen: any;
    let release!: (t: string) => void;
    explain = (ctx) => ((seen = ctx), new Promise((r) => (release = r)));
    script(use(["act", { danger: "ask", id: "42" }]), fauxAssistantMessage("済み"), use(["act"]));
    await send("やって");
    const [a] = await pending();
    expect(a.summary).toBeUndefined();
    await vi.waitFor(() => expect(release).toBeDefined());
    const input = JSON.parse(typeof seen.messages[0].content === "string" ? seen.messages[0].content : seen.messages[0].content[0].text);
    expect(input).toMatchObject({ reasons: ["危ない"], call: { args: { id: "42" } }, messages: [{ from: "user", text: "やって" }] });
    expect(JSON.stringify(seen.systemPrompt)).not.toContain('decision');
    release('{"purpose":"P","effect":"E","caution":"C"}');
    await vi.waitFor(async () => expect((await pending())[0].summary).toEqual({ purpose: "P", effect: "E", caution: "C" }));
    await decide(a.id, "approve");
    await idle();

    // 要約が来る前に決めてもよく、後から来たものは捨てる
    await send("もう一度");
    const [b] = await pending();
    await decide(b.id, "deny");
    await idle();
    release('{"purpose":"P","effect":"E"}');
    await new Promise((r) => setTimeout(r, 20));
    expect((await stores.approvals.get(b.id))!.summary).toBeUndefined();
    expect(judged).toEqual([]);
  });

  it("can still be decided when the summary fails", async () => {
    await common({ act: policy("ask") });
    explain = () => "わかりません";
    script(use(["act"]));
    await send("やって");
    await vi.waitFor(async () => expect((await pending())[0].summary).toEqual({ error: expect.any(String) }));
    await decide((await pending())[0].id, "approve");
    await idle();
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("remembers the choice for this bot, keeping its other rules", async () => {
    await common({ act: policy("ask"), read: policy("ask", ["ask", when("id", "x")]) });
    script(use(["act"]), use(["act"]), fauxAssistantMessage("済み"), use(["read", { id: "x" }]), use(["read", { id: "y" }]), use(["read", { id: "y" }]));
    await send("やって");
    const [a] = await pending();
    expect(a.remember.allow.map((o: any) => o.label)).toEqual(["この道具すべて"]);
    expect((await call("POST", `/v1/approvals/${a.id}`, { decision: "approve", remember: 5 })).status).toBe(400);
    expect((await call("POST", `/v1/approvals/${a.id}`, { decision: "approve", remember: 0 })).json).toMatchObject({ status: "approved", remembered: "この道具すべて" });
    await idle();
    expect(execute).toHaveBeenCalledTimes(2); // 2 回目は聞かれない

    // 条件付きの決まりで聞かれたものは、登録しても変わらないので出さない
    await send("読んで");
    const [b] = await pending();
    expect(b.remember.allow).toEqual([]);
    await decide(b.id, "approve");
    const [d] = await vi.waitFor(async () => {
      const l = await pending();
      expect(l[0].id).not.toBe(b.id);
      return l;
    });
    expect((await call("POST", `/v1/approvals/${d.id}`, { decision: "deny", remember: 0 })).json.remembered).toContain("条件");
    await idle();
    expect((await results()).at(-1)).toMatchObject({ approval: { status: "blocked" } });
    expect((await stores.agents.get("alice"))!.tools[0]!.policies).toEqual({ act: policy("allow"), read: policy("deny", ["ask", when("id", "x")]) });
  });

  it("does not remember the losing choice when two devices decide", async () => {
    await common({ act: policy("ask") });
    script(use(["act"]));
    await send("やって");
    const [a] = await pending();
    const r = await Promise.all([
      call("POST", `/v1/approvals/${a.id}`, { decision: "deny" }),
      call("POST", `/v1/approvals/${a.id}`, { decision: "approve", remember: 0 }),
      call("POST", `/v1/approvals/${a.id}`, { decision: "question", text: "何？" }),
    ]);
    expect(r.map((x) => x.status).sort()).toEqual([200, 409, 409]);
    await idle();
    if (r[1]!.status !== 200) expect((await stores.agents.get("alice"))!.tools[0]!.policies).toBeUndefined();
    if (r[2]!.status !== 200) expect(JSON.stringify(await history())).not.toContain("何？");
  });

  it("answers a question instead of running, for all waiting calls of the run", async () => {
    await common({ act: policy("ask"), read: policy("auto", ["ask", when("id", "never")]) });
    let seen: any;
    script(use(["act", { id: "1" }], ["act", { id: "2" }]), (ctx: any) => ((seen = structuredClone(ctx.messages)), fauxAssistantMessage("これは…です")), use(["act", { id: "1" }]));
    await send("やって");
    const [a] = await pending(2);
    expect((await call("POST", `/v1/approvals/${a.id}`, { decision: "question", text: "何が起こる？" })).json.status).toBe("questioned");
    await idle();
    expect(execute).not.toHaveBeenCalled();
    expect((await results()).map((r) => r.approval.status)).toEqual(["questioned", "questioned"]);
    expect(JSON.stringify(seen.at(-1))).toContain("何が起こる？");
    const h = await history();
    expect(h.at(-1)).toMatchObject({ role: "assistant", parts: [{ text: "これは…です" }] });
    expect(h.at(-2)).toMatchObject({ role: "user", parts: [{ text: "何が起こる？" }] });
    // 前の承認は使い回さず、もう一度聞く
    await send("じゃあ実行して");
    const [b] = await pending();
    await decide(b.id, "approve");
    await idle();
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("does not stop the run for repeated questions", async () => {
    await common({ act: policy("ask") });
    script(use(["act"]), use(["act"]), use(["act"]), use(["act"]), fauxAssistantMessage("答え"));
    await send("やって");
    let last = "";
    for (let i = 0; i < 4; i++) {
      const [a] = await vi.waitFor(async () => {
        const l = await pending();
        expect(l[0].id).not.toBe(last);
        return l;
      });
      last = a.id;
      await call("POST", `/v1/approvals/${a.id}`, { decision: "question", text: `質問${i}` });
    }
    await idle();
    expect((await history()).at(-1)).toMatchObject({ parts: [{ text: "答え" }] });
  });

  it("takes questions in ordinary chats too", async () => {
    await common({ act: policy("ask") });
    await call("PUT", "/v1/agents/chat", { name: "chat", modelId: "faux/faux-1", systemPrompt: "x", tools: [{ providerId: "svc", include: ["act"] }] });
    script(use(["act"]), fauxAssistantMessage("説明します"));
    const s = (await call("POST", "/v1/sessions", {})).json;
    // 応答は SSE で、実行が終わるまで返らない
    void call("POST", `/v1/sessions/${s.id}/messages`, { text: "やって" }).catch(() => {});
    const [a] = await pending();
    expect((await call("POST", `/v1/approvals/${a.id}`, { decision: "question", text: "これは何？" })).status).toBe(200);
    await vi.waitFor(async () => {
      const m = await stores.messages.listBySession(s.id);
      expect(m.slice(-2).map((x) => [x.role, (x.parts[0] as any).text])).toEqual([["user", "これは何？"], ["assistant", "説明します"]]);
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it("runs the shown arguments exactly once after approval", async () => {
    await common({ act: policy("ask") });
    const events: any[] = [];
    const ac = new AbortController();
    void (async () => {
      for await (const e of c.hub.subscribe(ac.signal)) events.push(e);
    })();
    script(use(["act", { id: "42" }]));
    await send("やって");
    const [a] = await pending();
    expect(a).toMatchObject({ agentId: "alice", tool: "svc__act", args: { id: "42" }, status: "pending" });
    await new Promise((r) => setTimeout(r, 150)); // 道具の制限時間（100ms）を過ぎても待つ
    expect(execute).not.toHaveBeenCalled();
    expect((await decide(a.id, "approve")).json.status).toBe("approved");
    await idle();
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0]![2]).toEqual({ id: "42" });
    expect((await results())[0]).toMatchObject({ isError: false, approval: { status: "approved" } });
    expect((await decide(a.id, "deny")).status).toBe(409);
    expect((await decide("nope", "deny")).status).toBe(404);
    expect((await call("GET", "/v1/approvals")).json).toEqual([]);
    expect(judged).toEqual([]);
    ac.abort();
    expect(events.filter((e) => /^approval\.(requested|resolved)$/.test(e.event.type)).map((e) => [e.agentId, e.event.type, e.event.approval.status])).toEqual([
      ["alice", "approval.requested", "pending"],
      ["alice", "approval.resolved", "approved"],
    ]);
  });

  it("tells the model about a denial and keeps going", async () => {
    await bot({ act: policy("ask") });
    let seen = "";
    script(use(["act"]), (ctx: any) => ((seen = JSON.stringify(ctx.messages)), fauxAssistantMessage("やめました")));
    await send("やって");
    const [a] = await pending();
    const r = await Promise.all([decide(a.id, "deny", " 今日はだめ "), decide(a.id, "deny", "今日はだめ")]);
    expect(r.map((x) => x.status).sort()).toEqual([200, 409]);
    await idle();
    expect(execute).not.toHaveBeenCalled();
    expect(seen).toContain("ユーザーが拒否したため、実行していません。（理由：今日はだめ）");
    expect((await results())[0]).toMatchObject({ isError: true, approval: { status: "denied", note: "今日はだめ" } });
    expect((await history()).at(-1).parts[0].text).toBe("やめました");
  });

  it("prohibits, and follows changes made while waiting", async () => {
    await common({ act: policy("allow", ["deny", when("id", "lock*", "like")]) });
    await bot({ act: policy("allow") });
    script(use(["act", { id: "LOCK.1" }]), use(["act"]), use(["act", { id: "a" }]));
    await send("1");
    await idle();
    expect(execute).toHaveBeenCalledTimes(1);
    expect((await results()).map((r) => r.approval?.status)).toEqual(["blocked", "blocked", undefined]);

    await common({ act: policy("ask") });
    await bot({});
    script(use(["act"]));
    await send("2");
    const [a] = await pending();
    await common({ act: policy("deny") });
    await decide(a.id, "approve");
    await idle();
    expect(execute).toHaveBeenCalledTimes(1);
    expect((await results()).at(-1).approval.status).toBe("blocked");
  });

  it("keeps parallel calls independent", async () => {
    await common({ act: policy("ask"), read: policy("allow") });
    script(use(["act", { id: "1" }], ["read"], ["act", { id: "2" }]));
    await send("並べて");
    const list = await pending(2);
    expect(list.map((a) => a.args.id)).toEqual(["1", "2"]);
    expect(execute.mock.calls.map((x) => x[1])).toEqual(["read"]);
    await decide(list[1].id, "approve");
    await decide(list[0].id, "deny");
    await idle();
    expect(execute.mock.calls.map((x) => (x[2] as any).id)).toEqual([undefined, "2"]);
  });

  it("does not run when the request cannot be saved or the rules cannot be read", async () => {
    await common({ act: policy("ask") });
    vi.spyOn(stores.approvals, "save").mockRejectedValueOnce(new Error("disk full"));
    script(use(["act"]));
    await send("1");
    await idle();
    stores.toolProviders.get = async () => Promise.reject(new Error("broken"));
    const spec = { name: "x", description: "", inputSchema: {}, origin: { providerId: "svc", tool: "act" }, execute: async () => ({ content: [] }) };
    const { ToolGate } = await import("@karakuri/core");
    const g = new ToolGate({ tools: { assess: () => undefined, rememberOptions: () => ({ allow: [], deny: [] }), applyChange: (_p, b) => b }, stores, approvals: c.approvals, judge: {} as any, logger: silent }).open("alice");
    expect(await g(spec, {}, { runId: "r", sessionId: "s", callId: "c" })).toMatchObject({ ok: false, mark: { status: "blocked" } });
    expect(execute).not.toHaveBeenCalled();
  });

  it.each([
    ["abort", () => call("POST", "/v1/bots/alice/chat/abort")],
    ["abort-all", () => call("POST", "/v1/bots/abort-all")],
    ["reset", () => call("POST", "/v1/bots/alice/chat/reset")],
    ["delete", () => call("DELETE", "/v1/bots/alice")],
  ])("stops waiting on %s", async (_n, stop) => {
    await common({ act: policy("ask") });
    script(use(["act"]));
    await send("やって");
    const [a] = await pending();
    expect((await stop()).status).toBeLessThan(300);
    await pending(0);
    await vi.waitFor(async () => expect(await stores.inbox.listOpen()).toEqual([]));
    expect([404, 409]).toContain((await decide(a.id, "approve")).status);
    expect(execute).not.toHaveBeenCalled();
  });

  it("expires after 12 hours", async () => {
    await common({ act: policy("ask") });
    const real = globalThis.setTimeout;
    const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: any, ms?: number, ...a: any[]) => real(fn, ms === 12 * 3600_000 ? 10 : ms, ...a)) as any);
    try {
      script(use(["act"]));
      await send("やって");
      await idle();
    } finally {
      spy.mockRestore();
    }
    expect((await results())[0]).toMatchObject({ approval: { status: "expired" } });
    expect(execute).not.toHaveBeenCalled();
  });

  it("never runs a pending call after a restart, and leaves a note", async () => {
    await common({ act: policy("ask"), read: policy("allow") });
    script(use(["read"], ["act"]));
    await send("やって");
    const [a] = await pending();
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
    await boot(); // 前のサーバーは、待ったまま消えたことにする
    await c.approvals.recover();
    await c.bots.start();
    expect((await decide(a.id, "approve")).status).toBe(409);
    await idle();
    expect(execute).toHaveBeenCalledTimes(1);
    const r = await results();
    expect(r.map((x) => x.content[0].text)).toEqual([expect.stringContaining("実行済みの可能性"), expect.stringContaining("実行していません")]);
    expect(r[1].approval).toEqual({ status: "cancelled" });
    await c.approvals.recover();
    expect(await results()).toHaveLength(2);
    let seen = "";
    script((ctx: any) => ((seen = JSON.stringify(ctx.messages)), fauxAssistantMessage("はい")));
    await send("続けて");
    await vi.waitFor(() => expect(seen).toContain("実行済みの可能性"));
    expect(seen).not.toContain("No result provided");
  });

  it("does not count a waiting run as busy", async () => {
    await common({ act: policy("ask") });
    script(use(["act"]));
    await send("やって");
    const [a] = await pending();
    const runs = (c.approvals as any).d.runs;
    await Promise.race([runs.whenIdle(new AbortController().signal), new Promise((_, no) => setTimeout(() => no(new Error("busy")), 500))]);
    await decide(a.id, "deny");
    await idle();
  });

  it("runs undeclared tools through the judge, without bot text or results", async () => {
    execute.mockResolvedValueOnce({ content: [{ type: "text", text: "ひみつの結果" }] });
    script(fauxAssistantMessage([{ type: "text", text: "ボットの独り言" }, fauxToolCall("svc__read", { id: "r" })], { stopReason: "toolUse" }), use(["act", { id: "42" }]));
    await send("42 を消して");
    await idle();
    expect(execute).toHaveBeenCalledTimes(2);
    expect((await results())[1]).toMatchObject({ isError: false, approval: { status: "auto-approved", note: "頼まれた範囲" } });
    expect(judged[1]).toEqual({
      assistant_role: "alice の役割",
      messages: [{ from: "user", text: "42 を消して" }],
      previous_calls: [{ tool: "svc__read", args: '{"id":"r"}' }],
      call: { tool: "svc__act", description: "act の説明", args: { id: "42" } },
    });
    expect(JSON.stringify(judged)).not.toMatch(/ひみつの結果|独り言/);
    expect((await call("GET", "/v1/approvals")).json).toEqual([]);
  });

  it("shows the judge what the user said when another Bot passes the request on", async () => {
    await call("PUT", "/v1/bots/bob", { name: "bob", modelId: "faux/faux-1", systemPrompt: "bob の役割", tools: [{ providerId: "svc", include: ["act"] }] });
    const route = async (ctx: any) => {
      if (ctx.systemPrompt?.includes("審査する係")) {
        const t = ctx.messages[0].content;
        judged.push(JSON.parse(typeof t === "string" ? t : t[0].text));
        return fauxAssistantMessage('{"decision":"allow","reason":"頼まれた範囲"}');
      }
      if (ctx.messages.at(-1).role === "toolResult") return fauxAssistantMessage("済み");
      if (ctx.systemPrompt?.includes("bob の役割")) return use(["act", { id: "42" }]);
      return fauxAssistantMessage([fauxToolCall("message_agent", { target: "bob", message: "42 を片付けて", expects_reply: false })], { stopReason: "toolUse" });
    };
    faux.setResponses(Array.from({ length: 20 }, () => route) as any);
    await send("bob に 42 を消すよう頼んで");
    await vi.waitFor(() => expect(judged).toHaveLength(1));
    // Bot が言い換えた依頼だけでなく、本人の原文も渡す
    expect(judged[0].messages).toEqual([
      { from: "user (ほかのアシスタントに宛てた発言。この作業は、そこから頼まれたもの)", text: "bob に 42 を消すよう頼んで" },
      { from: "bot (alice)", text: "42 を片付けて" },
    ]);
    await idle();
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("refuses without asking when the judge denies or fails", async () => {
    const answers = ['{"decision":"deny","reason":"頼まれていません"}', "わかりません", new Error("down")];
    for (const a of answers) {
      judge = () => {
        if (a instanceof Error) throw a;
        return a;
      };
      script(use(["act"]));
      await send("やって");
      await idle();
      expect((await results()).at(-1)).toMatchObject({ isError: true, approval: { status: "auto-denied", note: expect.any(String) } });
    }
    expect((await results())[0].content[0].text).toContain("（理由：頼まれていません）");
    judge = () => '{"decision":"allow","reason":"x"}';
    const n = judged.length;
    script(use(["act", { id: "あ".repeat(9000) }]));
    await send("長い");
    await idle();
    expect((await results()).at(-1).approval).toMatchObject({ status: "auto-denied", note: expect.stringContaining("長すぎ") });
    expect(judged).toHaveLength(n);
    expect(execute).not.toHaveBeenCalled();
    expect((await call("GET", "/v1/approvals")).json).toEqual([]);
  });

  it("uses the chosen model and guide, and refuses when that model is gone", async () => {
    expect((await call("PUT", "/v1/settings", { approvalJudge: { modelId: "faux/nope" } })).status).toBe(404);
    expect((await call("PUT", "/v1/settings", { approvalJudge: { modelId: "faux/faux-2", guide: "読むのは自由" } })).json.approvalJudge.modelId).toBe("faux/faux-2");
    const models: string[] = [];
    judge = (_i, id) => (models.push(id), '{"decision":"allow","reason":"x"}');
    script(use(["act"]));
    await send("1");
    await idle();
    expect(models).toEqual(["faux-2"]);
    expect(judged[0].user_guide).toBe("読むのは自由");
    await call("DELETE", "/v1/models/faux/faux-2");
    script(use(["act"]));
    await send("2");
    await idle();
    expect((await results()).at(-1).approval.status).toBe("auto-denied");
    expect(execute).toHaveBeenCalledTimes(1);

    expect((await call("PUT", "/v1/settings", { approvalJudge: null })).json.approvalJudge).toBeUndefined();
    script(use(["act"]));
    await send("3");
    await idle();
    expect(models).toEqual(["faux-2", "faux-1"]);
  });

  it("layers the settings of an agent over the common ones", async () => {
    const put = (approvalJudge?: unknown) => call("PUT", "/v1/bots/alice", { name: "alice", modelId: "faux/faux-1", ...(approvalJudge !== undefined ? { approvalJudge } : {}) });
    const models: string[] = [];
    judge = (_i, id) => (models.push(id), '{"decision":"allow","reason":"x"}');
    const run = async () => {
      script(use(["act"]));
      await send("やって");
      await idle();
      return judged.at(-1);
    };
    await call("PUT", "/v1/settings", { approvalJudge: { modelId: "faux/faux-2", guide: "共通" } });
    expect((await put({ modelId: "faux/nope" })).status).toBe(404);

    // 目安は両方を渡し、モデルは共通に合わせる
    expect((await put({ guide: " 個別 " })).json.approvalJudge).toEqual({ guide: "個別" });
    expect(await run()).toMatchObject({ user_guide: "共通", agent_guide: "個別" });
    // null は、共通のモデルを使わない
    expect((await put({ modelId: null })).json.approvalJudge).toEqual({ modelId: null });
    expect((await run()).agent_guide).toBeUndefined();
    expect(models).toEqual(["faux-2", "faux-1"]);

    // 省略すると保ち、null で消える
    expect((await put()).json.approvalJudge).toEqual({ modelId: null });
    expect((await put(null)).json.approvalJudge).toBeUndefined();
    expect((await put({ guide: " " })).json.approvalJudge).toBeUndefined();

    // 指定したモデルを消しても、ほかの項目は保存でき、判定は拒否になる
    await call("PUT", "/v1/settings", { approvalJudge: null });
    await put({ modelId: "faux/faux-2" });
    await call("DELETE", "/v1/models/faux/faux-2");
    expect((await put({ modelId: "faux/faux-2", guide: "x" })).status).toBe(200);
    await run();
    expect((await results()).at(-1).approval).toMatchObject({ status: "auto-denied", note: expect.stringContaining("alice") });
  });

  it("stops a run after three automatic denials in a row", async () => {
    const no = '{"decision":"deny","reason":"だめ"}';
    const yes = '{"decision":"allow","reason":"よい"}';
    const answers = [no, no, yes, no, no, no, yes];
    judge = () => answers.shift()!;
    script(...Array.from({ length: 7 }, (_, i) => use(["act", { id: String(i) }])));
    await send("試して");
    await idle();
    expect((await call("GET", "/v1/bots/alice/chat")).json.lastRun).toMatchObject({ status: "failed", error: expect.stringContaining("続けて 3 回") });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("keeps policies when omitted and drops those of unselected tools", async () => {
    const p = policy("deny");
    await bot({ act: p, read: p });
    expect((await bot()).json.tools[0].policies).toEqual({ act: p, read: p });
    const r = await call("PUT", "/v1/bots/alice", { name: "alice", modelId: "faux/faux-1", tools: [{ providerId: "svc", include: ["act"] }] });
    expect(r.json.tools[0].policies).toEqual({ act: p });
    expect((await bot({})).json.tools[0].policies).toBeUndefined();
    await common({ act: p });
    expect((await call("PUT", "/v1/tool-providers/svc", { name: "別名" })).json.policies).toEqual({ act: p });
    expect((await call("POST", "/v1/tool-providers/svc/refresh")).json.policies).toEqual({ act: p });
    expect((await common({ act: { action: "allow", rules: [{ when: [], action: "deny" }] } })).status).toBe(400);
  });
});
