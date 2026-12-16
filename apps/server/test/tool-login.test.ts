import { beforeEach, describe, expect, it } from "vitest";
import { mergeTools, ToolService, type AgentProfile, type Stores, type ToolDefinition, type ToolDriver, type ToolProviderRuntime } from "@karakuri/core";
import { createMemoryStores } from "@karakuri/store-memory";

const silent = { debug() {}, info() {}, warn() {}, error() {} };
const def = (name: string, description = name): ToolDefinition => ({ name, description, inputSchema: { type: "object", properties: { a: { type: "string" } } } });
const bot = (include: string[]): AgentProfile => ({ id: "a", kind: "bot", name: "Bot", modelId: "m", thinkingLevel: "off", systemPrompt: "", tools: [{ providerId: "x", include }], skills: [] });

describe("external tool providers", () => {
  let stores: Stores;
  let found: ToolDefinition[];
  let fail: boolean;
  let closed: number;
  let last: ToolProviderRuntime;
  let tools: ToolService;
  const ref = "tool:x:oauth";

  beforeEach(async () => {
    stores = createMemoryStores();
    found = [def("one"), def("two")];
    fail = false;
    closed = 0;
    const driver: ToolDriver = {
      kind: "remote",
      label: "外部",
      description: "",
      multiple: true,
      remoteTools: true,
      internalSecrets: ["oauth"],
      fields: [],
      parseConfig: (raw) => raw,
      discover: async (p) => {
        last = p;
        if (fail) throw new Error("ログインが必要です");
        return found;
      },
      execute: async () => ({ content: [{ type: "text", text: "ok" }] }),
      login: {
        status: async (p) => (p.config.auth ? { state: (await p.secret("oauth")) ? "ok" : "none" } : undefined),
        start: async (_p, o) => ({ url: `https://idp.example/?r=${encodeURIComponent(o.redirectUrl)}` }),
        finish: async (params, _user, runtime) => {
          if (params.get("state") !== "good") return undefined;
          await (await runtime("x")).setInternalSecret("oauth", "s3cret-value");
          return { providerId: "x" };
        },
        logout: async (p) => void (await p.setInternalSecret("oauth", undefined)),
      },
      close: async () => void closed++,
    };
    tools = new ToolService({ stores, drivers: [driver], clock: { now: () => new Date() }, logger: silent });
    await tools.create({ id: "x", kind: "remote", name: "外部", config: { auth: true } });
    await tools.refresh("x");
  });

  const sent = async (include = ["one", "two"]) => JSON.stringify((await tools.collect(bot(include))).map((t) => [t.name, t.description, t.inputSchema]));

  it("keeps the definitions sent to the model until the user refreshes", async () => {
    const before = await sent();
    found = [{ inputSchema: { properties: { a: { type: "string" } }, type: "object" }, description: "two", name: "two" }, def("one")];
    await tools.refreshAll();
    expect(await sent()).toBe(before);
    expect((await tools.get("x")).changedTools).toBeUndefined();

    found = [def("one", "書き換えた説明"), def("three")];
    await tools.refreshAll();
    expect(await sent()).toBe(before);
    const v = await tools.get("x");
    expect(v.changedTools).toEqual(["one", "two"]);
    expect(v.tools.map((t) => t.name)).toEqual(["one", "three", "two"]);

    fail = true;
    await tools.refreshAll();
    expect(await sent()).toBe(before);

    fail = false;
    await tools.refresh("x");
    expect((await tools.get("x")).changedTools).toBeUndefined();
    expect(await sent()).toContain("書き換えた説明");
  });

  it("reuses a definition only when its contents are the same", () => {
    const old = def("one");
    expect(mergeTools([old], [def("one")], false).tools[0]).toBe(old);
    expect(mergeTools([old], [def("one", "x")], false)).toEqual({ tools: [def("one", "x")], changed: [] });
  });

  it("hides unexposed tools, also from bots that chose them and during a run", async () => {
    const [one] = await tools.collect(bot(["one"]));
    await stores.agents.upsert(bot(["one"]));
    const n = closed;
    await tools.update("x", { expose: ["two"] });
    expect(closed).toBe(n);
    expect((await tools.collect(bot(["one", "two"]))).map((t) => t.origin?.tool)).toEqual(["two"]);
    await expect(one!.execute({}, { runId: "r", sessionId: "s", callId: "c" })).rejects.toThrow("今は使えません");
    await tools.update("x", { name: "別名" });
    expect((await tools.get("x")).expose).toEqual(["two"]);
    await tools.update("x", { expose: null });
    expect((await tools.get("x")).expose).toBeUndefined();
  });

  it("logs in and out, and never writes back a token after logout", async () => {
    expect((await tools.get("x")).login).toEqual({ state: "none" });
    await expect(tools.finishLogin(new URLSearchParams("state=bad"), "u")).rejects.toThrow("手続きが見つかりません");
    await tools.finishLogin(new URLSearchParams("state=good"), "u");
    expect((await tools.get("x")).login).toEqual({ state: "ok" });
    expect(JSON.stringify(await tools.list())).not.toContain("s3cret-value");

    const stale = last;
    const n = closed;
    expect(await stale.setInternalSecret("oauth", "rotated")).toBe(true);
    expect(closed).toBe(n);
    await tools.update("x", { name: "名前だけ" });
    expect(await stale.setInternalSecret("oauth", "rotated2")).toBe(true);

    await tools.logout("x");
    expect(await stale.setInternalSecret("oauth", "late")).toBe(false);
    expect(await stores.secrets.has(ref)).toBe(false);
  });

  it("refuses writes from before a change of the connection, and removes tokens on delete", async () => {
    await tools.finishLogin(new URLSearchParams("state=good"), "u");
    const stale = last;
    await expect(stale.setInternalSecret("other", "v")).rejects.toThrow();
    await tools.update("x", { config: { auth: true, url: "https://other" } });
    expect(await stale.setInternalSecret("oauth", "late")).toBe(false);
    await tools.delete("x");
    expect(await stores.secrets.has(ref)).toBe(false);
    expect(await stale.setInternalSecret("oauth", "late")).toBe(false);
  });
});
