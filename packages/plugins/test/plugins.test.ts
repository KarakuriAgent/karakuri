import { createHmac } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { verifyHmacSha256, type PluginManifest } from "@karakuri/plugin-sdk";
import { createMemoryStores } from "@karakuri/store-memory";
import { createSqliteStores, openDatabase } from "@karakuri/store-sqlite";
import { PluginManager } from "../src/index.js";

const silent = { debug() {}, info() {}, warn() {}, error() {} };

function writePlugin(dir: string, manifest: Record<string, unknown>, code: string, extraFiles: Record<string, string> = {}) {
  mkdirSync(dir, { recursive: true, mode: 0o755 });
  writeFileSync(join(dir, "karakuri-plugin.json"), JSON.stringify(manifest, null, 2));
  writeFileSync(join(dir, String(manifest.entry ?? "index.mjs").replace(/^\.\//, "")), code);
  for (const [rel, content] of Object.entries(extraFiles)) {
    const full = join(dir, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }
}

describe("PluginManager discovery, validation, isolation", () => {
  let root: string;
  let pluginsDir: string;
  let configPath: string;
  let dataDir: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "karakuri-plugins-"));
    pluginsDir = join(root, "plugins");
    configPath = join(root, "plugins.json");
    dataDir = join(root, "plugin-data");
    mkdirSync(pluginsDir, { recursive: true, mode: 0o700 });
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("loads plugins from directory and external path in plugins.json, skipping disabled ones", async () => {
    const extDir = join(root, "ext-beta");
    writePlugin(
      join(pluginsDir, "alpha"),
      { id: "alpha", name: "Alpha", version: "1.0.0", apiVersion: 1, entry: "./index.mjs", capabilities: ["tools"] },
      `export default {
        setup(ctx) {
          ctx.logger.info("alpha setup");
          ctx.registerToolDriver({
            kind: "alpha",
            label: "Alpha",
            description: "alpha tool",
            multiple: false,
            fields: [],
            parseConfig: (r) => r,
            discover: async () => [{ name: "ping", description: "ping", inputSchema: { type: "object", properties: {} } }],
            execute: async () => ({ content: [{ type: "text", text: "pong" }] }),
          });
        }
      };`,
    );
    writePlugin(
      extDir,
      { id: "beta", name: "Beta", version: "0.2.0", apiVersion: 1, entry: "./index.mjs", capabilities: ["prompts"] },
      `export default {
        setup(ctx) {
          ctx.registerPromptContributor({ id: "note", contribute: async () => "beta prompt" });
        }
      };`,
    );
    writePlugin(
      join(pluginsDir, "gamma"),
      { id: "gamma", name: "Gamma", version: "0.1.0", apiVersion: 1, entry: "./index.mjs", capabilities: [] },
      `export default { setup() { throw new Error("should not run"); } };`,
    );

    writeFileSync(
      configPath,
      JSON.stringify({
        plugins: {
          beta: { enabled: true, path: extDir },
          gamma: { enabled: false },
        },
      }),
      { mode: 0o600 },
    );
    chmodSync(configPath, 0o600);

    const pm = new PluginManager({ pluginsDir, configPath, dataDir, logger: silent });
    await pm.load();

    const { plugins, configError } = await pm.list();
    expect(configError).toBeUndefined();
    expect(plugins.map((p) => [p.id, p.status, p.source.kind])).toEqual([
      ["alpha", "active", "dir"],
      ["beta", "active", "external"],
      ["gamma", "disabled", "dir"],
    ]);
    expect(pm.toolDrivers().map((d) => d.kind)).toEqual(["alpha"]);
    expect(pm.promptContributors().map((p) => p.id)).toEqual(["beta:note"]);
    expect(pm.logs("alpha")?.some((l) => l.message === "alpha setup")).toBe(true);

    // protectedPaths に plugins, plugins.json, plugin-data, 外部パスが含まれる
    const prot = pm.protectedPaths();
    expect(prot).toContain(resolve(pluginsDir));
    expect(prot).toContain(resolve(configPath));
    expect(prot).toContain(resolve(dataDir));
    expect(prot).toContain(resolve(extDir));
  });

  it("rejects plugins.json with loose permissions", async () => {
    const extDir = join(root, "ext-only");
    writePlugin(extDir, { id: "ext", name: "Ext", version: "1.0.0", apiVersion: 1, entry: "./index.mjs", capabilities: [] }, "export default { setup() {} };");
    writeFileSync(configPath, JSON.stringify({ plugins: { ext: { path: extDir } } }), { mode: 0o644 });
    chmodSync(configPath, 0o644);

    const pm = new PluginManager({ pluginsDir, configPath, dataDir, logger: silent });
    await pm.load();

    expect((await pm.list()).configError).toContain("chmod 600");
    expect((await pm.list()).plugins).toHaveLength(0);
  });

  it("rejects reserved id, apiVersion mismatch, path traversal entry, and symlink escape", async () => {
    writePlugin(
      join(pluginsDir, "core"),
      { id: "core", name: "Core", version: "1.0.0", apiVersion: 1, entry: "./index.mjs", capabilities: [] },
      "export default { setup() {} };",
    );
    writePlugin(
      join(pluginsDir, "future"),
      { id: "future", name: "Future", version: "1.0.0", apiVersion: 99, entry: "./index.mjs", capabilities: [] },
      "export default { setup() {} };",
    );
    writeFileSync(join(root, "outside.mjs"), "export default { setup() {} };");
    mkdirSync(join(pluginsDir, "escape"), { recursive: true });
    writeFileSync(
      join(pluginsDir, "escape", "karakuri-plugin.json"),
      JSON.stringify({ id: "escape", name: "Escape", version: "1.0.0", apiVersion: 1, entry: "../../outside.mjs", capabilities: [] }),
    );
    mkdirSync(join(pluginsDir, "sym"), { recursive: true });
    symlinkSync(join(root, "outside.mjs"), join(pluginsDir, "sym", "index.mjs"));
    writeFileSync(
      join(pluginsDir, "sym", "karakuri-plugin.json"),
      JSON.stringify({ id: "sym", name: "Sym", version: "1.0.0", apiVersion: 1, entry: "./index.mjs", capabilities: [] }),
    );

    const pm = new PluginManager({ pluginsDir, configPath, dataDir, logger: silent });
    await pm.load();

    const byId = Object.fromEntries((await pm.list()).plugins.map((p) => [p.id, p]));
    expect(byId.core?.status).toBe("failed");
    expect(byId.future?.status).toBe("failed");
    expect(byId.future?.error).toContain("apiVersion");
    expect(byId.escape?.status).toBe("failed");
    expect(byId.sym?.status).toBe("failed");
  });

  it("isolates failing setup/start plugins and rolls back partial registrations", async () => {
    const manifestOk: PluginManifest = { id: "good", name: "Good", version: "1.0.0", apiVersion: 1, entry: "x.mjs", capabilities: ["tools"] };
    const manifestBadSetup: PluginManifest = { id: "bad-setup", name: "BadSetup", version: "1.0.0", apiVersion: 1, entry: "x.mjs", capabilities: ["tools"] };
    const manifestBadStart: PluginManifest = { id: "bad-start", name: "BadStart", version: "1.0.0", apiVersion: 1, entry: "x.mjs", capabilities: ["tools"] };

    const makeDriver = (kind: string) => ({
      kind,
      label: kind,
      description: "",
      multiple: false,
      fields: [],
      parseConfig: (r: Record<string, unknown>) => r,
      discover: async () => [],
      execute: async () => ({ content: [{ type: "text" as const, text: "ok" }] }),
    });

    const pm = new PluginManager({
      pluginsDir,
      configPath,
      dataDir,
      logger: silent,
      inline: [
        { manifest: manifestOk, plugin: { setup: (ctx) => ctx.registerToolDriver(makeDriver("good")) } },
        {
          manifest: manifestBadSetup,
          plugin: {
            setup(ctx) {
              ctx.registerToolDriver(makeDriver("bad-setup"));
              throw new Error("boom in setup");
            },
          },
        },
        {
          manifest: manifestBadStart,
          plugin: {
            setup: (ctx) => ctx.registerToolDriver(makeDriver("bad-start")),
            start: async () => {
              throw new Error("boom in start");
            },
          },
        },
      ],
    });
    await pm.load();
    await pm.startAll();

    const byId = Object.fromEntries((await pm.list()).plugins.map((p) => [p.id, p]));
    expect(byId.good?.status).toBe("active");
    expect(byId["bad-setup"]?.status).toBe("failed");
    expect(byId["bad-setup"]?.error).toContain("boom in setup");
    expect(byId["bad-start"]?.status).toBe("degraded");
    expect(byId["bad-start"]?.error).toContain("boom in start");

    // bad-setup の途中登録はロールバックされている
    expect(pm.toolDrivers().map((d) => d.kind)).toEqual(["good", "bad-start"]);
  });

  it("画面から送られたファイルは、送り元のプラグインにだけ見せる", async () => {
    const owners: string[] = [];
    const uploads = {
      get: (id: string, owner: `plugin:${string}`) => (owners.push(owner), id === "upl_a" && owner === "plugin:a" ? { id, name: "a.txt", mimeType: "text/plain", size: 1, received: 1, done: true, path: "/x/a" } : undefined),
      remove: (id: string, owner: `plugin:${string}`) => id === "upl_a" && owner === "plugin:a",
    };
    let seen: unknown[] = [];
    const m = (id: string): PluginManifest => ({ id, name: id, version: "1.0.0", apiVersion: 1, entry: "x.mjs", capabilities: [] });
    const pm = new PluginManager({
      pluginsDir,
      configPath,
      dataDir,
      logger: silent,
      uploads,
      inline: [
        { manifest: m("a"), plugin: { setup: (ctx) => void (seen = [ctx.uploads.get("upl_a"), ctx.uploads.remove("upl_a")]) } },
        { manifest: m("b"), plugin: { setup: (ctx) => void seen.push(ctx.uploads.get("upl_a"), ctx.uploads.remove("upl_a")) } },
      ],
    });
    await pm.load();
    expect(seen).toEqual([{ id: "upl_a", name: "a.txt", mimeType: "text/plain", size: 1, path: "/x/a" }, true, undefined, false]);
    expect(owners).toEqual(["plugin:a", "plugin:b"]);
  });

  it("enforces capabilities, denyCapabilities, tool kind namespace, and rejects system tools", async () => {
    const pm = new PluginManager({
      pluginsDir,
      configPath,
      dataDir,
      logger: silent,
      inline: [
        {
          manifest: { id: "nocap", name: "NoCap", version: "1.0.0", apiVersion: 1, entry: "x.mjs", capabilities: [] },
          plugin: { setup: (ctx) => ctx.registerPublicRoutes((r) => r.get("/x", (c) => c.text("x"))) },
        },
        {
          manifest: { id: "denied", name: "Denied", version: "1.0.0", apiVersion: 1, entry: "x.mjs", capabilities: ["http:public"] },
          deniedCapabilities: ["http:public"],
          plugin: { setup: (ctx) => ctx.registerPublicRoutes((r) => r.get("/x", (c) => c.text("x"))) },
        },
        {
          manifest: { id: "badns", name: "BadNs", version: "1.0.0", apiVersion: 1, entry: "x.mjs", capabilities: ["tools"] },
          plugin: {
            setup: (ctx) =>
              ctx.registerToolDriver({
                kind: "other",
                label: "Other",
                description: "",
                multiple: false,
                fields: [],
                parseConfig: (r) => r,
                discover: async () => [],
                execute: async () => ({ content: [] }),
              }),
          },
        },
        {
          manifest: { id: "sys", name: "Sys", version: "1.0.0", apiVersion: 1, entry: "x.mjs", capabilities: ["tools"] },
          plugin: {
            setup: (ctx) =>
              ctx.registerToolDriver({
                kind: "sys",
                label: "Sys",
                description: "",
                multiple: false,
                system: true,
                fields: [],
                parseConfig: (r) => r,
                discover: async () => [],
                execute: async () => ({ content: [] }),
              }),
          },
        },
      ],
    });

    await pm.load();
    const byId = Object.fromEntries((await pm.list()).plugins.map((p) => [p.id, p]));
    expect(byId.nocap?.status).toBe("failed");
    expect(byId.denied?.status).toBe("failed");
    expect(byId.badns?.status).toBe("failed");
    expect(byId.sys?.status).toBe("failed");
    expect(pm.toolDrivers()).toHaveLength(0);
    expect(pm.publicRoutes()).toHaveLength(0);
  });

  it("registers a WebSocket relay only with the http capability and drops it when the plugin is disabled", async () => {
    const resolver = () => ({ url: "ws://127.0.0.1:1/" });
    const pm = new PluginManager({
      pluginsDir,
      configPath,
      dataDir,
      logger: silent,
      inline: [
        {
          manifest: { id: "wsok", name: "WsOk", version: "1.0.0", apiVersion: 1, entry: "x.mjs", capabilities: ["http"] },
          plugin: { setup: (ctx) => ctx.registerWebSocketProxy(resolver) },
        },
        {
          manifest: { id: "wsnocap", name: "WsNoCap", version: "1.0.0", apiVersion: 1, entry: "x.mjs", capabilities: [] },
          plugin: { setup: (ctx) => ctx.registerWebSocketProxy(resolver) },
        },
        {
          manifest: { id: "wstwice", name: "WsTwice", version: "1.0.0", apiVersion: 1, entry: "x.mjs", capabilities: ["http"] },
          plugin: {
            setup: (ctx) => {
              ctx.registerWebSocketProxy(resolver);
              ctx.registerWebSocketProxy(resolver);
            },
          },
        },
      ],
    });

    await pm.load();
    const byId = Object.fromEntries((await pm.list()).plugins.map((p) => [p.id, p]));
    expect(byId.wsok).toMatchObject({ status: "active", registered: { websocket: true } });
    expect(byId.wsnocap?.status).toBe("failed");
    expect(byId.wstwice?.status).toBe("failed");
    expect(pm.wsProxy("wsok")).toBe(resolver);
    expect(pm.wsProxy("wsnocap")).toBeUndefined();

    await pm.updateConfig("wsok", { enabled: false });
    expect(pm.wsProxy("wsok")).toBeUndefined();
    await pm.stopAll();
  });

  it.each([
    ["memory", () => createMemoryStores()],
    ["sqlite", () => createSqliteStores(openDatabase(":memory:"), Buffer.alloc(32))],
  ])("isolates plugin kv, secrets, and data dir per plugin (%s)", async (_name, makeStores) => {
    const stores = makeStores();
    await stores.secrets.set("provider:openai", "core-secret");

    let ctxA: any;
    let ctxB: any;
    const pm = new PluginManager({
      pluginsDir,
      configPath,
      dataDir,
      logger: silent,
      inline: [
        {
          manifest: { id: "plug-a", name: "A", version: "1.0.0", apiVersion: 1, entry: "x.mjs", capabilities: ["storage", "secrets"] },
          plugin: { setup: (c) => void (ctxA = c) },
        },
        {
          manifest: { id: "plug-b", name: "B", version: "1.0.0", apiVersion: 1, entry: "x.mjs", capabilities: ["storage", "secrets"] },
          plugin: { setup: (c) => void (ctxB = c) },
        },
      ],
    });
    pm.attachStores(stores);
    await pm.load();

    // KVS 分離
    await ctxA.storage.kv.set("k1", { a: 1 });
    await ctxA.storage.kv.set("pref/x", "hello");
    await ctxB.storage.kv.set("k1", { b: 2 });

    expect(await ctxA.storage.kv.get("k1")).toEqual({ a: 1 });
    expect(await ctxB.storage.kv.get("k1")).toEqual({ b: 2 });
    expect((await ctxA.storage.kv.list("pref/")).map((e: any) => e.key)).toEqual(["pref/x"]);
    expect(await ctxB.storage.kv.delete("pref/x")).toBe(false);

    // 1 MB 超えの値は拒否
    await expect(ctxA.storage.kv.set("huge", "x".repeat(1024 * 1024 + 10))).rejects.toThrow();

    // 専用データフォルダとパス外抜け防止
    expect(ctxA.storage.dir).toBe(join(dataDir, "plug-a"));
    expect(ctxA.storage.resolvePath("sub/file.txt")).toContain(join("plug-a", "sub", "file.txt"));
    expect(() => ctxA.storage.resolvePath("../plug-b/secret.txt")).toThrow();

    // Secrets 分離
    await ctxA.secrets.set("token", "secret-a");
    await ctxB.secrets.set("token", "secret-b");
    expect(await ctxA.secrets.get("token")).toBe("secret-a");
    expect(await ctxB.secrets.get("token")).toBe("secret-b");
    expect(await ctxA.secrets.get("openai")).toBeUndefined();
    expect(await stores.secrets.get("provider:openai")).toBe("core-secret");
  });

  it("accepts parts pages without entry, and rejects pages that mix up entry and kind", async () => {
    const page = (extra: Record<string, unknown>) => ({ id: "pg", label: "画面", placement: "sidebar", ...extra });
    const write = (id: string, pages: unknown[]) =>
      writePlugin(join(pluginsDir, id), { id, name: id, version: "1.0.0", apiVersion: 1, entry: "./index.mjs", capabilities: ["ui"], ui: { pages } }, "export default { setup() {} };", {
        "ui/index.html": "<html></html>",
      });
    write("mixed", [page({ kind: "parts" }), { ...page({ entry: "./ui/index.html" }), id: "html" }]);
    write("parts-entry", [page({ kind: "parts", entry: "./ui/index.html" })]);
    write("html-no-entry", [page({})]);

    const pm = new PluginManager({ pluginsDir, configPath, dataDir, logger: silent });
    await pm.load();
    const byId = Object.fromEntries((await pm.list()).plugins.map((p) => [p.id, p]));
    expect(byId.mixed).toMatchObject({
      status: "active",
      ui: { pages: [{ id: "pg", kind: "parts" }, { id: "html" }] },
      uiEntries: { pages: { html: "ui/index.html" } },
    });
    expect(byId.mixed?.ui?.pages[1]).not.toHaveProperty("kind");
    expect(byId.mixed?.uiEntries?.pages).not.toHaveProperty("pg");
    expect(byId["parts-entry"]?.status).toBe("failed");
    expect(byId["html-no-entry"]?.status).toBe("failed");
    await pm.stopAll();
  });

  it("registers parts pages only with the ui capability and a matching parts page", async () => {
    const ui = { pages: [{ id: "pg", label: "画面", kind: "parts" as const, placement: "sidebar" as const }, { id: "html", label: "HTML", entry: "x.html", placement: "sidebar" as const }] };
    const render = () => ({ blocks: [{ type: "text" as const, text: "hi" }] });
    const pm = new PluginManager({
      pluginsDir,
      configPath,
      dataDir,
      logger: silent,
      inline: [
        { manifest: { id: "ok", name: "Ok", version: "1", apiVersion: 1, entry: "x.mjs", capabilities: ["ui"], ui }, plugin: { setup: (ctx) => ctx.registerPage("pg", { render }) } },
        { manifest: { id: "nocap", name: "NoCap", version: "1", apiVersion: 1, entry: "x.mjs", capabilities: [], ui }, plugin: { setup: (ctx) => ctx.registerPage("pg", { render }) } },
        { manifest: { id: "html", name: "Html", version: "1", apiVersion: 1, entry: "x.mjs", capabilities: ["ui"], ui }, plugin: { setup: (ctx) => ctx.registerPage("html", { render }) } },
        { manifest: { id: "missing", name: "Missing", version: "1", apiVersion: 1, entry: "x.mjs", capabilities: ["ui"], ui }, plugin: { setup: (ctx) => ctx.registerPage("nope", { render }) } },
      ],
    });
    await pm.load();
    const byId = Object.fromEntries((await pm.list()).plugins.map((p) => [p.id, p]));
    expect(byId.ok?.status).toBe("active");
    expect(byId.nocap?.status).toBe("failed");
    expect(byId.html?.status).toBe("failed");
    expect(byId.missing?.status).toBe("failed");
    expect(await pm.renderPage("ok", "pg")).toEqual({ blocks: [{ type: "text", text: "hi" }] });
    // action がなければ操作は受け付けない
    await expect(pm.pageAction("ok", "pg", { action: "x" })).rejects.toThrow("操作を受け付けません");

    await pm.updateConfig("ok", { enabled: false });
    await expect(pm.renderPage("ok", "pg")).rejects.toThrow();
    await pm.stopAll();
  });

  it("lets plugins use parts that other plugins share", async () => {
    const ui = { pages: [{ id: "pg", label: "画面", kind: "parts" as const, placement: "sidebar" as const }] };
    const manifest = (id: string) => ({ id, name: id, version: "1", apiVersion: 1, entry: "x.mjs", capabilities: ["ui" as const], ui });
    const part = (name: string) => ({ type: "part" as const, name, data: "D", fallback: `代わり:${name}` });
    const pm = new PluginManager({
      pluginsDir,
      configPath,
      dataDir,
      logger: silent,
      inline: [
        {
          manifest: manifest("pdf"),
          plugin: {
            setup: (ctx) => {
              ctx.registerPart("inner", (d) => [{ type: "text", text: `中:${String(d)}` }]);
              ctx.registerPart("preview", () => [part("inner"), { type: "buttons", buttons: [{ label: "開く", action: "open" }] }], { shared: true });
              ctx.registerPart("loop", () => [part("loop")], { shared: true });
            },
          },
        },
        { manifest: manifest("user"), plugin: { setup: (ctx) => ctx.registerPage("pg", { render: () => ({ blocks: [part("pdf/preview"), part("pdf/inner"), part("pdf/loop"), part("inner")] }) }) } },
      ],
    });
    await pm.load();
    // 公開した部品は使え、その中では登録した側の部品も使える。公開していないもの・終わらないものは代わりの文にする
    expect((await pm.renderPage("user", "pg")).blocks).toEqual([
      { type: "text", text: "中:D" },
      { type: "buttons", buttons: [{ label: "開く", action: "open" }] },
      ...["代わり:pdf/inner", "代わり:loop", "代わり:inner"].map((text) => ({ type: "text", text })),
    ]);
    await pm.updateConfig("pdf", { enabled: false });
    expect((await pm.renderPage("user", "pg")).blocks[0]).toEqual({ type: "text", text: "代わり:pdf/preview" });
    await pm.stopAll();
  });

  it("lets the settings tab be a parts page under the id 'settings'", async () => {
    const tab = (id: string, ui: Record<string, unknown>) =>
      writePlugin(join(pluginsDir, id), { id, name: id, version: "1.0.0", apiVersion: 1, entry: "./index.mjs", capabilities: ["ui"], ui }, "export default { setup() {} };", { "ui/index.html": "<html></html>" });
    tab("parts-tab", { settingsTab: { label: "設定", kind: "parts" } });
    tab("parts-tab-entry", { settingsTab: { label: "設定", kind: "parts", entry: "./ui/index.html" } });
    tab("html-tab-no-entry", { settingsTab: { label: "設定" } });
    tab("clash", { settingsTab: { label: "設定", kind: "parts" }, pages: [{ id: "settings", label: "x", kind: "parts", placement: "sidebar" }] });
    // HTML の設定タブなら、ページ ID 'settings' も使える
    tab("html-ok", { settingsTab: { label: "設定", entry: "./ui/index.html" }, pages: [{ id: "settings", label: "x", kind: "parts", placement: "sidebar" }] });

    const pm = new PluginManager({ pluginsDir, configPath, dataDir, logger: silent });
    await pm.load();
    const byId = Object.fromEntries((await pm.list()).plugins.map((p) => [p.id, p]));
    expect(byId["parts-tab"]).toMatchObject({ status: "active", ui: { settingsTab: { label: "設定", kind: "parts" } }, uiEntries: { pages: {} } });
    expect(byId["parts-tab"]?.uiEntries).not.toHaveProperty("settingsTab");
    expect(byId["parts-tab-entry"]?.status).toBe("failed");
    expect(byId["html-tab-no-entry"]?.status).toBe("failed");
    expect(byId.clash?.status).toBe("failed");
    expect(byId["html-ok"]).toMatchObject({ status: "active", ui: { settingsTab: { label: "設定" } }, uiEntries: { settingsTab: "ui/index.html" } });
    await pm.stopAll();

    const render = () => ({ blocks: [{ type: "text" as const, text: "設定" }] });
    const inline = new PluginManager({
      pluginsDir: join(root, "none"),
      configPath,
      dataDir,
      logger: silent,
      inline: [
        { manifest: { id: "ok", name: "Ok", version: "1", apiVersion: 1, entry: "x.mjs", capabilities: ["ui"], ui: { settingsTab: { label: "設定", kind: "parts" } } }, plugin: { setup: (ctx) => ctx.registerPage("settings", { render }) } },
        { manifest: { id: "html", name: "Html", version: "1", apiVersion: 1, entry: "x.mjs", capabilities: ["ui"], ui: { settingsTab: { label: "設定", entry: "x.html" } } }, plugin: { setup: (ctx) => ctx.registerPage("settings", { render }) } },
      ],
    });
    await inline.load();
    expect(await inline.renderPage("ok", "settings")).toEqual({ blocks: [{ type: "text", text: "設定" }] });
    expect((await inline.list()).plugins.find((p) => p.id === "html")?.status).toBe("failed");
    await inline.stopAll();
  });

  it("verifies HMAC-SHA256 signatures with timing-safe comparison", () => {
    const secret = "top-secret";
    const body = '{"event":"moved"}';
    // openssl/node と一致する期待値
    const sig = "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
    expect(verifyHmacSha256(secret, body, sig)).toBe(true);
    expect(verifyHmacSha256(secret, body, sig.slice(7))).toBe(true);
    expect(verifyHmacSha256(secret, body + "!", sig)).toBe(false);
    expect(verifyHmacSha256(secret, body, "sha256=deadbeef")).toBe(false);
    expect(verifyHmacSha256(secret, body, undefined)).toBe(false);
  });
});
