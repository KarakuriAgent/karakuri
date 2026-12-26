import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fauxAssistantMessage, fauxToolCall, registerFauxProvider, type FauxProviderRegistration } from "@mariozechner/pi-ai";
import { checkCron, lastCronRun, readSignal, resolveWhen, worthRunning, type ScriptResult, type Stores, type ToolDriver } from "@karakuri/core";
import { createMemoryStores } from "@karakuri/store-memory";
import { createSqliteStores, openDatabase } from "@karakuri/store-sqlite";
import { scheduleTools } from "@karakuri/tools-basic";
import { createApp } from "../src/app.js";
import { SESSION_COOKIE } from "../src/auth/oidc.js";
import { MemoryAuthSessionStore } from "../src/auth/sessions.js";
import type { ServerConfig } from "../src/config.js";
import { createContainer } from "../src/container.js";

const ORIGIN = "http://karakuri.test";
const silent = { debug() {}, info() {}, warn() {}, error() {} };
const cfg: ServerConfig = {
  host: "127.0.0.1", port: 0, dataDir: "/nonexistent", dbPath: ":memory:", logLevel: "error", secretKey: Buffer.alloc(32), publicUrls: [ORIGIN],
  oidc: { issuer: "http://idp.invalid", clientId: "x", scopes: "openid email", allowedEmails: ["me@example.com"], sessionTtlMs: 3600_000, allowInsecure: true },
  webDir: "/nonexistent", localProviders: [],
};
const TOKYO = "Asia/Tokyo";
const d = (s: string) => new Date(s);
const MIN = 60_000;

describe("times", () => {
  const now = d("2026-12-17T09:00:00+09:00");
  const next = (expr: string, timezone = TOKYO, at = now) => resolveWhen({ type: "cron", expr }, timezone, at).nextRunAt;
  it("finds the next time in the given zone", () => {
    expect(next("0 7 * * *")).toBe("2026-12-17T22:00:00.000Z");
    expect(next("0 9 L * *")).toBe("2026-12-31T00:00:00.000Z");
    expect(resolveWhen({ type: "once", at: "2026-12-18T09:00" }, TOKYO, now)).toEqual({ when: { type: "once", at: "2026-12-18T09:00+09:00" }, nextRunAt: "2026-12-18T00:00:00.000Z" });
  });
  it("runs once a day when the clocks change", () => {
    const ny = "America/New_York";
    expect(next("30 2 * * *", ny, d("2027-03-13T12:00:00Z"))).toBe("2027-03-14T07:00:00.000Z"); // 2:30 がない日
    expect(next("30 2 * * *", ny, d("2027-03-14T07:00:00Z"))).toBe("2027-03-15T06:30:00.000Z");
    expect(next("30 1 * * *", ny, d("2027-11-06T12:00:00Z"))).toBe("2027-11-07T05:30:00.000Z"); // 1:30 が 2 度ある日
    expect(next("30 1 * * *", ny, d("2027-11-07T05:30:00Z"))).toBe("2027-11-08T06:30:00.000Z");
  });
  it("refuses times that are wrong, past, never or too often", () => {
    for (const e of ["* * * * *", "*/4 * * * *", "0,2 9 * * *", "0 0 30 2 *", "61 * * * *", "0 7 * *", "* * * * * *", "x"]) expect(() => checkCron(e, TOKYO, now), e).toThrow();
    expect(() => checkCron("*/5 * * * *", TOKYO, now)).not.toThrow();
    expect(() => checkCron("0 7 * * *", "Nope/Zone", now)).toThrow();
    for (const at of ["2026-12-17T08:59", "2026-12-18", "あした"]) expect(() => resolveWhen({ type: "once", at }, TOKYO, now), at).toThrow();
  });
  it("finds the last missed time and whether it still matters", () => {
    expect(lastCronRun("0 7 * * *", TOKYO, d("2026-12-01T07:00:00+09:00"), now)).toEqual(d("2026-12-17T07:00:00+09:00"));
    expect(lastCronRun("*/5 * * * *", TOKYO, d("2024-12-01T07:00:00+09:00"), d("2026-12-17T09:03:00+09:00"))).toEqual(now);
    expect(lastCronRun("0 0 1 1 *", TOKYO, d("2026-01-01T00:00:00+09:00"), now)).toEqual(d("2026-01-01T00:00:00+09:00"));
    const due = d("2026-12-17T07:00:00+09:00");
    expect(worthRunning("0 7 * * *", TOKYO, due, d("2026-12-17T19:00:00+09:00"))).toBe(true);
    expect(worthRunning("0 7 * * *", TOKYO, due, d("2026-12-17T19:00:01+09:00"))).toBe(false);
  });
  it("reads the signal of a script", () => {
    expect(readSignal(" \n")).toEqual({ wake: false, output: "" });
    expect(readSignal('log\n{"wakeAgent": false}\n\n')).toEqual({ wake: false, output: "log" });
    expect(readSignal('雨\n{"wakeAgent": true}\n')).toEqual({ wake: true, output: "雨" });
    expect(readSignal('{"wakeAgent": false}\n雨')).toEqual({ wake: true, output: '{"wakeAgent": false}\n雨' });
    expect(readSignal('{"a":1}')).toEqual({ wake: true, output: '{"a":1}' });
  });
});

describe.each([
  ["memory", () => createMemoryStores()],
  ["sqlite", () => createSqliteStores(openDatabase(":memory:"), Buffer.alloc(32))],
])("schedules (%s)", (_n, makeStores: () => Stores) => {
  let faux: FauxProviderRegistration;
  let c: ReturnType<typeof createContainer>;
  let stores: Stores;
  let now: Date;
  let call: (method: string, path: string, body?: unknown) => Promise<{ status: number; json: any }>;
  let reply: (ctx: any) => any;
  let verdict: string;
  let judged: any[];
  let seen: any[];
  let script: (s: { command: string }, signal: AbortSignal) => Promise<ScriptResult>;
  const ran = vi.fn();
  const ok = (stdout: string, o: Partial<ScriptResult> = {}): ScriptResult => ({ exitCode: 0, timedOut: false, stdout, stderr: "", ...o });

  const boot = async () => {
    const shell: ToolDriver = {
      kind: "shell", label: "コマンド", description: "", multiple: false, fields: [], parseConfig: () => ({}),
      discover: async () => [{ name: "run", description: "run", inputSchema: { type: "object", properties: {} } }],
      execute: async () => ({ content: [{ type: "text", text: "ok" }] }),
      script: { tool: "run", run: async (_p, s, ctx) => (ran(s, ctx.agentId), script(s, ctx.signal)) },
    };
    const authSessions = new MemoryAuthSessionStore();
    const clock = { now: () => new Date(now) };
    c = createContainer(cfg, { stores, authSessions, logger: silent, clock, toolDrivers: [shell, scheduleTools({ service: () => c.schedules, clock })] });
    const app = createApp({ ...c, logger: silent, version: "test" });
    const { token } = await authSessions.create({ sub: "u1", email: "me@example.com" }, 24 * 3600_000);
    call = async (method, path, body) => {
      const res = await app.request(path, { method, headers: { cookie: `${SESSION_COOKIE}=${token}`, origin: ORIGIN, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      const t = await res.text();
      return { status: res.status, json: t ? JSON.parse(t) : undefined };
    };
  };

  beforeEach(async () => {
    now = d("2026-12-17T06:00:00+09:00");
    ran.mockReset();
    seen = [];
    judged = [];
    verdict = "allow";
    reply = () => fauxAssistantMessage("見ました");
    script = async () => ok("");
    faux = registerFauxProvider({ api: "faux-sch", provider: "faux", models: [{ id: "faux-1" }], tokensPerSecond: 100000 });
    faux.setResponses(
      Array.from({ length: 200 }, () => (ctx: any) => {
        if (ctx.systemPrompt?.includes("審査する係")) {
          judged.push(JSON.parse(ctx.messages[0].content.map?.((x: any) => x.text).join("") ?? ctx.messages[0].content));
          return fauxAssistantMessage(`{"decision":"${verdict}","reason":"x"}`);
        }
        if (ctx.systemPrompt?.includes("説明する係")) return fauxAssistantMessage('{"purpose":"p","effect":"e"}');
        seen.push(ctx);
        return reply(ctx);
      }) as any,
    );
    stores = makeStores();
    await boot();
    await call("PUT", "/v1/settings", { timezone: TOKYO });
    await call("POST", "/v1/providers", { id: "faux", kind: "faux-sch", baseUrl: "http://faux.invalid" });
    await call("POST", "/v1/models", { providerId: "faux", modelId: "faux-1", contextWindow: 100_000, maxTokens: 1000 });
    for (const id of ["chat", "alice", "bob"]) await call("POST", "/v1/agents", { id, name: id, modelId: "faux/faux-1" });
    await call("POST", "/v1/tool-providers", { id: "shell", kind: "shell", name: "コマンド" });
    await call("POST", "/v1/tool-providers/shell/refresh");
    await c.tools.registerSystem();
    for (const id of ["alice", "bob"]) await choose(id);
    await c.schedules.start();
  });
  afterEach(() => {
    c.schedules.stop();
    faux.unregister();
  });

  const choose = (id: string, o: { shell?: boolean; policies?: object } = {}) =>
    call("PUT", `/v1/bots/${id}`, {
      name: id, modelId: "faux/faux-1",
      tools: [...(o.shell === false ? [] : [{ providerId: "shell", include: ["run"], ...(o.policies ? { policies: o.policies } : {}) }]), { providerId: "schedule", include: ["list_schedules", "save_schedule", "delete_schedule"] }],
    });
  const daily = { type: "cron", expr: "0 7 * * *" };
  const add = async (o: object = {}, bot = "alice") => (await call("POST", `/v1/bots/${bot}/schedules`, { name: "朝の確認", when: daily, instruction: "予定を教えて", ...o })).json;
  const list = async (bot = "alice") => (await call("GET", `/v1/bots/${bot}/schedules`)).json as any[];
  const runs = async (id: string, bot = "alice") => (await call("GET", `/v1/bots/${bot}/schedules/${id}/runs`)).json as any[];
  const events = async (bot = "alice") => ((await call("GET", `/v1/bots/${bot}/chat/messages`)).json.messages as any[]).filter((m) => m.role === "user" && m.author?.type === "event");
  const idle = () =>
    vi.waitFor(async () => {
      expect(await stores.schedules.listOpenRuns()).toEqual([]);
      expect(await stores.inbox.listOpen()).toEqual([]);
      for (const b of ["alice", "bob"]) expect((await call("GET", `/v1/bots/${b}`)).json?.state?.running ?? false).toBe(false);
    }, 5000);
  const at = async (s: string) => {
    now = d(s);
    await c.schedules.tick();
    await idle();
  };
  const restart = async () => {
    c.schedules.stop();
    await boot();
    await c.bots.start();
    await c.schedules.start();
    await idle();
  };
  const say = async (text: string, bot = "alice") => {
    await call("POST", `/v1/bots/${bot}/chat/messages`, { text });
  };
  /** 1 回だけ道具を呼んで終わる */
  const uses = (name: string, args: object) => {
    let n = 0;
    reply = () => (n++ ? fauxAssistantMessage("終わり") : fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" }));
  };
  const pending = () =>
    vi.waitFor(async () => {
      const [a] = await stores.approvals.listPending();
      expect(a).toBeDefined();
      return a!;
    });

  it("runs a repeated schedule at its time, once each", async () => {
    const s = await add();
    expect(s).toMatchObject({ enabled: true, instructionBy: "user", nextRunAt: "2026-12-16T22:00:00.000Z" });
    await at("2026-12-17T06:59:59+09:00");
    expect(await events()).toHaveLength(0);
    await at("2026-12-17T07:00:05+09:00");
    await at("2026-12-17T07:00:20+09:00");
    expect(await events()).toHaveLength(1);
    const [m] = await events();
    expect(m.author).toEqual({ type: "event", name: "朝の確認", scheduleId: s.id, instruction: "予定を教えて", instructionBy: "user", silence: {} });
    expect(m.parts[0].text).toBe("登録しておいた時刻になりました。\n\n指示：\n予定を教えて");
    expect((await runs(s.id))[0]).toMatchObject({ status: "delivered", trigger: "time", outcome: { status: "done" }, reply: "見ました" });
    expect((await call("GET", "/v1/bots/alice")).json.state.unread).toBe(true);
    await at("2026-12-18T07:00:00+09:00");
    expect(await events()).toHaveLength(2);
  });

  describe("ending in silence", () => {
    const unread = async (bot: string) => (await call("GET", `/v1/bots/${bot}`)).json.state.unread;
    const lastInput = (ctx: any) => JSON.stringify(ctx.messages.at(-1).content);
    const history = async (bot = "alice") => (await call("GET", `/v1/bots/${bot}/chat/messages`)).json.messages as any[];

    it("shows nothing when the bot has nothing to tell, but keeps it in the record", async () => {
      reply = () => fauxAssistantMessage(" `[SILENT]`\n");
      const streamed: any[] = [];
      const ac = new AbortController();
      void (async () => {
        for await (const e of c.hub.subscribe(ac.signal)) if ("sessionId" in e) streamed.push(e.event);
      })();
      const s = await add();
      await at("2026-12-17T07:00:00+09:00");
      ac.abort();
      expect(lastInput(seen[0])).toContain("[SILENT]");
      expect(lastInput(seen[0])).not.toContain("message_agent"); // メインを決めていない
      expect(seen[0].systemPrompt).not.toContain("[SILENT]");
      expect(await unread("alice")).toBe(false);
      expect((await history()).at(-1).meta.silent).toBe(true);
      expect(streamed.map((e) => e.type)).toContain("message.completed");
      expect(streamed.filter((e) => e.type === "text.delta")).toEqual([]);
      const [r] = await runs(s.id);
      expect(r.outcome).toMatchObject({ status: "done", silent: true });
      expect(r.reply).toBeUndefined();
    });

    it("tells the user when the reply is anything else, or when it failed", async () => {
      reply = () => fauxAssistantMessage("[SILENT] と返すほどではない変更がありました");
      await add();
      await at("2026-12-17T07:00:00+09:00");
      expect(await unread("alice")).toBe(true);
      expect((await history()).at(-1).meta.silent).toBeUndefined();
      await add({}, "bob");
      reply = () => fauxAssistantMessage("[SILENT]", { stopReason: "error", errorMessage: "boom" });
      await at("2026-12-18T07:00:00+09:00");
      expect(await unread("bob")).toBe(true);
    });

    it("keeps what the bot wrote before the signal, without telling the user", async () => {
      reply = () => fauxAssistantMessage("報告しました。\n\n**[SILENT]**\n");
      const s = await add();
      await at("2026-12-17T07:00:00+09:00");
      const last = (await history()).at(-1);
      expect(last.parts).toEqual([{ type: "text", text: "報告しました。" }]);
      expect(last.meta.quiet).toBe(true);
      expect(last.meta.silent).toBeUndefined();
      expect(await unread("alice")).toBe(false);
      expect((await runs(s.id))[0]).toMatchObject({ outcome: { status: "done", silent: true }, reply: "報告しました。" });
      // 文の途中に出てきただけなら、普通の返事
      reply = () => fauxAssistantMessage("[SILENT]\nの使い方を変えました");
      await at("2026-12-18T07:00:00+09:00");
      expect(await unread("alice")).toBe(true);
    });

    it("reports to the main bot, which alone tells the user", async () => {
      await call("PUT", "/v1/settings", { mainBotId: "bob" });
      let n = 0;
      reply = (ctx) =>
        lastInput(ctx).includes('from=\\"bot\\"')
          ? fauxAssistantMessage("移動の予定が変わったよ")
          : n++
            ? fauxAssistantMessage("[SILENT]")
            : fauxAssistantMessage([fauxToolCall("message_agent", { target: "bob", message: "移動を足した", expects_reply: false })], { stopReason: "toolUse" });
      await add();
      await at("2026-12-17T07:00:00+09:00");
      await vi.waitFor(async () => expect(await unread("bob")).toBe(true));
      await idle();
      expect(lastInput(seen[0])).toContain("必ず「bob」（id: bob）に message_agent で報告する");
      expect(await unread("alice")).toBe(false);
      expect((await history("bob")).at(-1).parts[0].text).toBe("移動の予定が変わったよ");
    });

    it("does not offer silence to the main bot, in talks, or for a failed script", async () => {
      await call("PUT", "/v1/settings", { mainBotId: "bob" });
      reply = () => fauxAssistantMessage("[SILENT]");
      await add({}, "bob");
      await at("2026-12-17T07:00:00+09:00");
      expect(lastInput(seen[0])).not.toContain("[SILENT]");
      expect(await unread("bob")).toBe(true);
      await say("やあ");
      await idle();
      expect(lastInput(seen[1])).not.toContain("[SILENT]");
      expect(await unread("alice")).toBe(true);
      await call("POST", "/v1/bots/alice/chat/read");
      script = async () => ok("", { exitCode: 2 });
      await add({ script: { command: "check" } });
      await at("2026-12-18T07:00:00+09:00");
      expect((await events()).at(-1).author.silence).toBeUndefined();
    });
  });

  it("runs a reminder once, however late", async () => {
    const s = await add({ when: { type: "once", at: "2026-12-17T09:00" } });
    await at("2026-12-20T10:30:00+09:00");
    await at("2026-12-20T10:31:00+09:00");
    expect(await events()).toHaveLength(1);
    expect((await events())[0].parts[0].text).toContain("本来は 2026-12-17（木）09:00 JST で、3 日 1 時間遅れています");
    expect((await list())[0]).toMatchObject({ enabled: false, endedAt: expect.any(String) });
    expect((await list())[0].nextRunAt).toBeUndefined();
    expect((await call("PUT", `/v1/bots/alice/schedules/${s.id}`, { enabled: true })).status).toBe(400);
    expect((await call("PUT", `/v1/bots/alice/schedules/${s.id}`, { when: { type: "once", at: "2026-12-21T09:00" } })).json).toMatchObject({ enabled: true, nextRunAt: "2026-12-21T00:00:00.000Z" });
    await at("2026-12-21T09:00:00+09:00");
    expect(await events()).toHaveLength(2);
    await at("2027-02-01T00:00:00+09:00");
    expect(await list()).toEqual([]);
  });

  it("runs only the last missed time, and skips it when the day is half over", async () => {
    const s = await add();
    c.schedules.stop();
    now = d("2026-12-21T12:00:00+09:00");
    await restart();
    expect(await events()).toHaveLength(1);
    expect((await events())[0].parts[0].text).toContain("5 時間遅れています");
    c.schedules.stop();
    now = d("2026-12-25T20:00:00+09:00");
    await restart();
    expect(await events()).toHaveLength(1);
    expect((await runs(s.id))[0]).toMatchObject({ status: "skipped", dueAt: "2026-12-24T22:00:00.000Z" });
    expect((await list())[0].nextRunAt).toBe("2026-12-25T22:00:00.000Z");
  });

  it("moves repeated schedules, but not reminders, with the time zone", async () => {
    await add();
    await add({ name: "固定", when: { ...daily, timezone: "Europe/Paris" } });
    await add({ name: "1 回", when: { type: "once", at: "2026-12-18T09:00" } });
    const before = Object.fromEntries((await list()).map((s) => [s.name, s.nextRunAt]));
    await call("PUT", "/v1/settings", { timezone: "America/New_York" });
    const after = Object.fromEntries((await list()).map((s) => [s.name, s.nextRunAt]));
    expect(after).toEqual({ ...before, 朝の確認: "2026-12-17T12:00:00.000Z" });
  });

  it("neither repeats nor loses a run when the server dies", async () => {
    const s = await add();
    const run = (o: object) => ({ id: "srn_x", scheduleId: s.id, agentId: "alice", trigger: "time", dueAt: s.nextRunAt, startedAt: s.nextRunAt, status: "delivering", inboxId: "inb_x", ...o }) as never;
    await stores.schedules.begin(s, run({}));
    await restart();
    expect(await events()).toHaveLength(1);
    await stores.schedules.saveRun(run({})); // 入れた後、記録する前に落ちた
    await restart();
    expect(await events()).toHaveLength(1);
    await stores.schedules.begin(s, run({ id: "srn_y", inboxId: "inb_y", status: "script" }));
    await restart();
    expect(ran).not.toHaveBeenCalled();
    expect((await runs(s.id))[0]).toMatchObject({ status: "failed", reason: expect.stringContaining("再起動") });
    expect((await events())[1].parts[0].text).toContain("スクリプトが失敗しました");
  });

  it("skips while the last one is still waiting", async () => {
    let open!: () => void;
    const wait = new Promise<void>((r) => (open = r));
    reply = async () => (await wait, fauxAssistantMessage("済み"));
    const s = await add({ when: { type: "cron", expr: "*/10 * * * *" } });
    for (const t of ["06:10", "06:20", "06:30"]) {
      now = d(`2026-12-17T${t}:00+09:00`);
      await c.schedules.tick();
      await vi.waitFor(async () => expect(await stores.schedules.listOpenRuns()).toEqual([]));
    }
    expect((await call("POST", `/v1/bots/alice/schedules/${s.id}/run`)).status).toBe(409);
    open();
    await idle();
    expect(await events()).toHaveLength(1);
    expect((await runs(s.id)).map((r) => [r.status, r.times])).toEqual([["skipped", 2], ["delivered", undefined]]);
  });

  it("wakes the bot only when the script says so", async () => {
    const s = await add({ script: { command: "check" } });
    await at("2026-12-17T07:00:00+09:00");
    script = async () => ok('log\n{"wakeAgent": false}\n', { stderr: "warning" });
    await at("2026-12-18T07:00:00+09:00");
    expect(await events()).toHaveLength(0);
    expect(await runs(s.id)).toMatchObject([{ status: "quiet", times: 2, script: { exitCode: 0, stderr: "warning" } }]);
    script = async () => ok("傘が要る\n", { stderr: "warning" });
    await at("2026-12-19T07:00:00+09:00");
    const [m] = await events();
    expect(m.parts[0].text).toContain("傘が要る");
    expect(m.parts[0].text).not.toContain("warning");
    expect(ran).toHaveBeenCalledTimes(3);
    expect(ran).toHaveBeenLastCalledWith({ command: "check", timeoutMs: 120_000 }, "alice");
  });

  it("tells about a failing script once until it works again", async () => {
    const s = await add({ script: { command: "check" } });
    script = async () => ok("", { exitCode: 2, stderr: "boom" });
    for (const day of [17, 18, 19]) await at(`2026-12-${day}T07:00:00+09:00`);
    expect(await events()).toHaveLength(1);
    expect((await events())[0].parts[0].text).toContain("boom");
    expect((await runs(s.id)).map((r) => r.status)).toEqual(["failed", "failed", "failed"]);
    script = async () => ok("");
    await at("2026-12-20T07:00:00+09:00");
    script = async () => ok("", { timedOut: true, exitCode: -1 });
    await at("2026-12-21T07:00:00+09:00");
    expect(await events()).toHaveLength(2);
  });

  it("needs the command tool for a script, and respects a ban", async () => {
    await choose("alice", { shell: false });
    expect((await call("POST", "/v1/bots/alice/schedules", { name: "x", when: daily, instruction: "x", script: { command: "x" } })).status).toBe(400);
    await choose("alice");
    const s = await add({ script: { command: "check" } });
    await choose("alice", { policies: { run: { action: "deny", rules: [] } } });
    await at("2026-12-17T07:00:00+09:00");
    expect(ran).not.toHaveBeenCalled();
    expect((await runs(s.id))[0]).toMatchObject({ status: "failed", reason: expect.stringContaining("禁止") });
    await choose("alice", { shell: false });
    expect((await list())[0].problem).toContain("コマンドの実行");
  });

  it("stops a script with everything else, and says nothing", async () => {
    script = (_s, signal) => new Promise((r) => signal.addEventListener("abort", () => r(ok("途中", { exitCode: 137 }))));
    const s = await add({ script: { command: "long" } });
    now = d("2026-12-17T07:00:00+09:00");
    await c.schedules.tick();
    await vi.waitFor(() => expect(ran).toHaveBeenCalled());
    await call("POST", "/v1/bots/abort-all");
    await idle();
    expect(await events()).toHaveLength(0);
    expect((await runs(s.id))[0]).toMatchObject({ status: "failed", reason: "途中で止めました" });
    expect((await list())[0].enabled).toBe(true);
  });

  it("lets the bot add, change and delete its own schedules only", async () => {
    const other = await add({}, "bob");
    uses("save_schedule", { name: "薬", after_minutes: 30, instruction: "薬を飲むよう伝える", cron: "", id: null });
    await say("30 分後に薬を教えて");
    await idle();
    const [s] = await list();
    expect(s).toMatchObject({ name: "薬", instructionBy: "bot", nextRunAt: "2026-12-16T21:30:00.000Z" });
    const results = async () => JSON.stringify((await call("GET", "/v1/bots/alice/chat/messages")).json.messages.filter((m: any) => m.role === "tool").at(-1));
    expect(await results()).toContain("次は 2026-12-17（木）06:30 JST");
    uses("list_schedules", {});
    await say("一覧");
    await idle();
    expect(await results()).toContain(s.id);
    expect(await results()).not.toContain(other.id);
    uses("save_schedule", { id: s.id, enabled: false });
    await say("止めて");
    await idle();
    expect((await list())[0].enabled).toBe(false);
    uses("delete_schedule", { id: other.id });
    await say("消して");
    await idle();
    expect(await results()).toContain("見つかりません");
    expect(await list("bob")).toHaveLength(1);
    uses("save_schedule", { name: "x", at: "2026-12-18T09:00", cron: "0 7 * * *", instruction: "x" });
    await say("両方");
    await idle();
    expect(await results()).toContain("1 つだけ");
  });

  it("does not take what the bot wrote for the user's permission until confirmed", async () => {
    uses("save_schedule", { name: "朝", cron: "0 7 * * *", instruction: "BOT-WROTE-THIS" });
    await say("朝よろしく");
    await idle();
    const [s] = await list();
    const trigger = async (t: string) => {
      judged = [];
      uses("run", {});
      await at(t);
      return judged[0].messages.find((m: any) => m.text.includes("BOT-WROTE"));
    };
    expect((await trigger("2026-12-17T07:00:00+09:00")).from).toMatch(/^bot/);
    expect((await call("POST", `/v1/bots/alice/schedules/${s.id}/confirm`, { instruction: "ほかの文" })).status).toBe(409);
    expect((await call("POST", `/v1/bots/alice/schedules/${s.id}/confirm`, { instruction: "BOT-WROTE-THIS" })).json.instructionBy).toBe("user");
    expect((await trigger("2026-12-18T07:00:00+09:00")).from).toBe("user");
    uses("save_schedule", { id: s.id, instruction: "BOT-WROTE-MORE" });
    await say("詳しくして");
    await idle();
    expect((await list())[0].instructionBy).toBe("bot");
  });

  it("asks the user before a bot registers a script, even when the tool is allowed", async () => {
    await call("PUT", "/v1/tool-providers/schedule", { policies: { save_schedule: { action: "allow", rules: [] } } });
    uses("save_schedule", { name: "朝", cron: "0 7 * * *", instruction: "教えて", command: "check" });
    await say("朝よろしく");
    const a = await pending();
    expect(a.reasons).toEqual(["決めた時刻に、毎回の承認なしで動くコマンドの登録"]);
    expect(await list()).toEqual([]);
    await call("POST", `/v1/approvals/${a.id}`, { decision: "approve" });
    await idle();
    const [s] = await list();
    expect(s).toMatchObject({ script: { command: "check" }, instructionBy: "user" });
    uses("save_schedule", { id: s.id, cron: "0 8 * * *" });
    await say("8 時にして");
    await idle();
    expect((await list())[0]).toMatchObject({ script: { command: "check" }, when: { expr: "0 8 * * *" } });
  });

  it("does not let a scheduled run schedule more, not even through another bot", async () => {
    await add();
    uses("save_schedule", { name: "増殖", after_minutes: 10, instruction: "また" });
    await at("2026-12-17T07:00:00+09:00");
    expect(await list()).toHaveLength(1);
    const turns: Record<string, number> = {};
    reply = (ctx) => {
      const me = ctx.systemPrompt.includes("「alice」") ? "alice" : "bob";
      const n = (turns[me] = (turns[me] ?? 0) + 1);
      if (n > 1) return fauxAssistantMessage("終わり");
      return fauxAssistantMessage([me === "alice" ? fauxToolCall("message_agent", { target: "bob", message: "登録して" }) : fauxToolCall("save_schedule", { name: "増殖", after_minutes: 10, instruction: "また" })], { stopReason: "toolUse" });
    };
    await at("2026-12-18T07:00:00+09:00");
    expect(turns.bob).toBeGreaterThan(1);
    expect(await list("bob")).toEqual([]);
  });

  it("lets a schedule add one-time schedules only when the user allowed it, and only directly", async () => {
    const s = await add({ canAddOnce: true });
    expect(s.canAddOnce).toBe(true);
    uses("save_schedule", { name: "出発の確認", at: "2026-12-17T10:05", instruction: "見て" });
    await at("2026-12-17T07:00:00+09:00");
    const once = (await list()).find((x) => x.name === "出発の確認");
    expect(once).toMatchObject({ when: { type: "once" }, instructionBy: "bot" });
    expect(once.canAddOnce).toBeUndefined();
    // 登録された予定からは、増やせない
    uses("save_schedule", { name: "増殖", after_minutes: 10, instruction: "また" });
    await at("2026-12-17T10:05:00+09:00");
    expect(await list()).toHaveLength(2);
    // 繰り返しと、時刻の変更はできない
    uses("save_schedule", { name: "増殖", cron: "0 8 * * *", instruction: "また" });
    await at("2026-12-18T07:00:00+09:00");
    uses("save_schedule", { id: s.id, cron: "0 8 * * *" });
    await at("2026-12-19T07:00:00+09:00");
    expect(await list()).toHaveLength(2);
    expect((await list()).find((x) => x.id === s.id).when.expr).toBe("0 7 * * *");
    // ほかの Bot に頼んでも、増やせない
    const turns: Record<string, number> = {};
    reply = (ctx) => {
      const me = ctx.systemPrompt.includes("「alice」") ? "alice" : "bob";
      const n = (turns[me] = (turns[me] ?? 0) + 1);
      if (n > 1) return fauxAssistantMessage("終わり");
      return fauxAssistantMessage([me === "alice" ? fauxToolCall("message_agent", { target: "bob", message: "登録して" }) : fauxToolCall("save_schedule", { name: "増殖", after_minutes: 10, instruction: "また" })], { stopReason: "toolUse" });
    };
    await at("2026-12-20T07:00:00+09:00");
    expect(turns.bob).toBeGreaterThan(1);
    expect(await list("bob")).toEqual([]);
    // オフに戻せる
    expect((await call("PUT", `/v1/bots/alice/schedules/${s.id}`, { canAddOnce: false })).json.canAddOnce).toBeUndefined();
    uses("save_schedule", { name: "増殖", after_minutes: 10, instruction: "また" });
    await at("2026-12-21T07:00:00+09:00");
    expect(await list()).toHaveLength(2);
  });

  it("goes away with the bot, and is not offered to the chat agent", async () => {
    const s = await add();
    expect((await call("POST", "/v1/bots/chat/schedules", { name: "x", when: daily, instruction: "x" })).status).toBe(404);
    expect((await call("GET", `/v1/bots/bob/schedules/${s.id}/runs`)).status).toBe(404);
    expect((await call("POST", "/v1/schedules/preview", { cron: "0 7 * * 1-5" })).json.runs).toHaveLength(5);
    expect((await call("GET", "/v1/schedules")).json).toHaveLength(1);
    await at("2026-12-17T07:00:00+09:00");
    expect((await call("DELETE", "/v1/bots/alice")).status).toBe(204);
    expect(await stores.schedules.list()).toEqual([]);
    expect(await stores.schedules.listRuns(s.id)).toEqual([]);
  });
});
