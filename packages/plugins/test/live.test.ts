import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ToolDriver } from "@karakuri/core";
import type { PluginManifest, PluginRuntime } from "@karakuri/plugin-sdk";
import { createMemoryStores } from "@karakuri/store-memory";
import { PluginManager, RUNTIME_DIR, type RuntimeServices } from "../src/index.js";

const silent = { debug() {}, info() {}, warn() {}, error() {} };
const clock = { now: () => new Date("2026-12-17T00:00:00Z") };

function writeFiles(dir: string, files: Record<string, string>) {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, ".."), { recursive: true, mode: 0o755 });
    writeFileSync(full, content);
  }
}

const manifest = (id: string, version: string, capabilities: string[] = ["tools"], entry = "./index.mjs") =>
  JSON.stringify({ id, name: id, version, apiVersion: 1, entry, capabilities });

/** lib.mjs の VERSION を返す道具を登録するプラグイン。setupThrows なら setup で失敗する */
const versionedPlugin = (id: string, version: string, setupThrows = false): Record<string, string> => ({
  "karakuri-plugin.json": manifest(id, version),
  "lib.mjs": `export const VERSION = ${JSON.stringify(version)};`,
  "index.mjs": `import { VERSION } from "./lib.mjs";
    export default {
      setup(ctx) {
        ${setupThrows ? 'throw new Error("broken release");' : ""}
        ctx.registerToolDriver({
          kind: ${JSON.stringify(id)}, label: ${JSON.stringify(id)}, description: "", multiple: false, fields: [],
          parseConfig: (r) => r, discover: async () => [],
          execute: async () => ({ content: [{ type: "text", text: VERSION }] }),
        });
      },
    };`,
});

describe("PluginManager live reload, SDK resolution and cleanup", () => {
  let root: string;
  let pluginsDir: string;
  let configPath: string;
  let dataDir: string;
  let drivers: Map<string, ToolDriver>;
  let runtime: RuntimeServices;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "karakuri-live-"));
    pluginsDir = join(root, "plugins");
    configPath = join(root, "plugins.json");
    dataDir = join(root, "plugin-data");
    mkdirSync(pluginsDir, { recursive: true, mode: 0o700 });
    drivers = new Map();
    runtime = {
      bots: { listBots: async () => [], deliverPluginEvent: async () => "i1", postMessage: async () => "m1", updatePosted: async () => true, removePosted: async () => true, setReactions: async () => true, listPosted: async () => ({ messages: [] }), sendChannelMessage: async () => ({ inboxId: "i1", status: "queued" }), listMessages: async () => ({ messages: [], hasMore: false }) },
      hub: { subscribe: () => (async function* () {})() } as never,
      clock,
      tools: {
        registerDriver: (d) => void drivers.set(d.kind, d),
        unregisterDriver: (k) => void drivers.delete(k),
        ensurePluginProvider: async () => {},
        refreshByKind: async () => ({ refreshed: 0, errors: [] }),
      },
    };
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const runTool = async (kind: string) => {
    const d = drivers.get(kind);
    if (!d) return undefined;
    const r = await d.execute({} as never, "x", {}, {} as never);
    return (r.content[0] as { text: string }).text;
  };

  it("reloads every file of an updated plugin, and rolls back when the new release fails", async () => {
    let release: Record<string, string> = versionedPlugin("gitplug", "1.0.0");
    const pm = new PluginManager({
      pluginsDir,
      configPath,
      dataDir,
      logger: silent,
      clock,
      cloneFn: async (_u, _r, dest) => {
        writeFiles(dest, release);
        return {};
      },
      installDepsFn: async () => {},
    });
    pm.attachRuntime(runtime);
    await pm.load();
    await pm.startAll();

    await pm.installFromGit({ gitUrl: "https://example.com/gitplug.git" });
    expect(await runTool("gitplug")).toBe("1.0.0");

    // 入口ファイルから読む lib.mjs まで新しくなる
    release = versionedPlugin("gitplug", "2.0.0");
    expect((await pm.updateFromGit("gitplug")).version).toBe("2.0.0");
    expect(await runTool("gitplug")).toBe("2.0.0");

    // 壊れた版は、前の版に戻す
    release = versionedPlugin("gitplug", "3.0.0", true);
    await expect(pm.updateFromGit("gitplug")).rejects.toThrow("前の版に戻しました");
    const [info] = (await pm.list()).plugins;
    expect(info).toMatchObject({ id: "gitplug", version: "2.0.0", status: "active" });
    expect(await runTool("gitplug")).toBe("2.0.0");
    expect(JSON.parse(readFileSync(join(pluginsDir, "gitplug", "karakuri-plugin.json"), "utf8")).version).toBe("2.0.0");

    // 止めると、読み込み用の複製も消える
    await pm.uninstall("gitplug");
    expect(existsSync(join(pluginsDir, RUNTIME_DIR)) ? readdirSync(join(pluginsDir, RUNTIME_DIR)) : []).toEqual([]);
  });

  it("installs a plugin kept in a folder of a repository, and updates it from the same folder", async () => {
    let release: Record<string, string> = versionedPlugin("subplug", "1.0.0");
    const cloned: string[] = [];
    const pm = new PluginManager({
      pluginsDir,
      configPath,
      dataDir,
      logger: silent,
      clock,
      cloneFn: async (_u, _r, dest) => {
        cloned.push(dest);
        writeFiles(join(dest, "plugin"), release);
        writeFiles(join(dest, "app"), { "build.gradle.kts": "// android" });
        return { commit: "c0ffee" };
      },
      installDepsFn: async () => {},
    });
    pm.attachRuntime(runtime);
    await pm.load();
    await pm.startAll();

    await expect(pm.installFromGit({ gitUrl: "https://example.com/assistant.git" })).rejects.toThrow("karakuri-plugin.json");
    const info = await pm.installFromGit({ gitUrl: "https://example.com/assistant.git", path: "./plugin/" });
    expect(info.origin).toMatchObject({ kind: "git", path: "plugin", commit: "c0ffee" });
    expect(await runTool("subplug")).toBe("1.0.0");
    // フォルダの中身だけを置き、ほかの部分や取得に使った一時フォルダは残さない
    expect(existsSync(join(pluginsDir, "subplug", "karakuri-plugin.json"))).toBe(true);
    expect(existsSync(join(pluginsDir, "subplug", "app"))).toBe(false);
    expect(cloned.every((d) => !existsSync(d))).toBe(true);

    release = versionedPlugin("subplug", "2.0.0");
    expect((await pm.updateFromGit("subplug")).version).toBe("2.0.0");
    expect(await runTool("subplug")).toBe("2.0.0");
  });

  it("refuses a folder that leaves the repository or links outside it", async () => {
    let layout: (dest: string) => void = () => {};
    const pm = new PluginManager({
      pluginsDir,
      configPath,
      dataDir,
      logger: silent,
      clock,
      cloneFn: async (_u, _r, dest) => {
        mkdirSync(dest, { recursive: true });
        layout(dest);
        return {};
      },
      installDepsFn: async () => {},
    });
    pm.attachRuntime(runtime);
    await pm.load();
    await pm.startAll();
    const install = (path: string) => pm.installFromGit({ gitUrl: "https://example.com/r.git", path });

    await expect(install("../plugin")).rejects.toThrow("フォルダが不正");
    await expect(install("/etc")).rejects.toThrow("フォルダが不正");
    await expect(install(".git")).rejects.toThrow("フォルダが不正");
    await expect(install("missing")).rejects.toThrow("ありません");

    layout = (dest) => {
      writeFiles(join(dest, "real"), versionedPlugin("linked", "1.0.0"));
      symlinkSync(join(dest, "real"), join(dest, "plugin"));
    };
    await expect(install("plugin")).rejects.toThrow("シンボリックリンク");

    layout = (dest) => {
      writeFiles(join(dest, "plugin"), versionedPlugin("leaky", "1.0.0"));
      writeFileSync(join(dest, "secret.txt"), "x");
      symlinkSync("../secret.txt", join(dest, "plugin", "secret.txt"));
    };
    await expect(install("plugin")).rejects.toThrow("外を指す");

    expect((await pm.list()).plugins).toEqual([]);
    expect(readdirSync(pluginsDir).filter((n) => n.startsWith(".staging-"))).toEqual([]);
  });

  it("lets installed plugins import @karakuri/plugin-sdk and get karakuri's own classes", async () => {
    writeFiles(join(pluginsDir, "sdkuser"), {
      "karakuri-plugin.json": manifest("sdkuser", "1.0.0", ["hooks"], "./index.js"),
      "package.json": JSON.stringify({ type: "module" }),
      "index.js": `import { definePlugin, KarakuriError } from "@karakuri/plugin-sdk";
        export default definePlugin({
          setup(ctx) {
            ctx.registerHookProvider({ id: "h", hooks: async () => ({ marker: new KarakuriError("invalid", "m") }) });
          },
        });`,
    });
    // 本番と同じく tsx の上で読む（vitest は外のフォルダのファイルを素の Node に任せるので、.ts の SDK を辿れない）
    const tsx = fileURLToPath(new URL("../../../node_modules/.bin/tsx", import.meta.url));
    const probe = fileURLToPath(new URL("./sdk-probe.ts", import.meta.url));
    const out = execFileSync(tsx, [probe, pluginsDir, root], { encoding: "utf8" });
    expect(JSON.parse(out.trim().split("\n").at(-1)!)).toEqual({ status: "active", same: true });
  }, 30_000);

  it("rejects .js entries that would be loaded as CommonJS", async () => {
    writeFiles(join(pluginsDir, "cjs"), {
      "karakuri-plugin.json": manifest("cjs", "1.0.0", [], "./index.js"),
      "index.js": "export default { setup() {} };",
    });
    const pm = new PluginManager({ pluginsDir, configPath, dataDir, logger: silent, clock });
    await pm.load();
    const [info] = (await pm.list()).plugins;
    expect(info?.status).toBe("failed");
    expect(info?.error).toContain('"type": "module"');
  });

  it("keeps methods of class-based prompt contributors and hook providers", async () => {
    class Contributor {
      id = "c";
      async contribute() {
        return "from class";
      }
    }
    class Hooks {
      id = "h";
      async hooks() {
        return { beforeToolCall: async () => undefined };
      }
    }
    const m: PluginManifest = { id: "classy", name: "Classy", version: "1.0.0", apiVersion: 1, entry: "./x.mjs", capabilities: ["prompts", "hooks"] };
    const pm = new PluginManager({
      pluginsDir,
      configPath,
      dataDir,
      logger: silent,
      inline: [{ manifest: m, plugin: { setup(ctx) { ctx.registerPromptContributor(new Contributor()); ctx.registerHookProvider(new Hooks()); } } }],
    });
    await pm.load();
    expect(await pm.promptContributors()[0]!.contribute({} as never)).toBe("from class");
    expect(pm.promptContributors()[0]!.id).toBe("classy:c");
    expect(typeof (await pm.hookProviders()[0]!.hooks({} as never)).beforeToolCall).toBe("function");
  });

  it("stops the other plugins even when one stop() throws synchronously", async () => {
    let stopped = false;
    const mk = (id: string): PluginManifest => ({ id, name: id, version: "1.0.0", apiVersion: 1, entry: "./x.mjs", capabilities: [] });
    const pm = new PluginManager({
      pluginsDir,
      configPath,
      dataDir,
      logger: silent,
      inline: [
        { manifest: mk("aaa"), plugin: { setup() {}, stop() { throw new Error("sync"); } } },
        { manifest: mk("bbb"), plugin: { setup() {}, stop() { stopped = true; } } },
      ],
    });
    await pm.load();
    await pm.stopAll();
    expect(stopped).toBe(true);
  });

  it("removes the plugin's data, secrets and folder on uninstall", async () => {
    const stores = createMemoryStores();
    writeFiles(join(pluginsDir, "keeper"), {
      "karakuri-plugin.json": manifest("keeper", "1.0.0", ["storage", "secrets"]),
      "index.mjs": `export default {
        setup() {},
        async start(rt) {
          await rt.storage.kv.set("k", 1);
          await rt.secrets.set("token", "s3cret");
          (await import("node:fs")).writeFileSync(rt.storage.resolvePath("cache.txt"), "x");
        },
      };`,
    });
    const pm = new PluginManager({ pluginsDir, configPath, dataDir, logger: silent, clock });
    pm.attachStores(stores);
    pm.attachRuntime(runtime, stores);
    await pm.load();
    await pm.startAll();
    expect(await stores.secrets.get("plugin:keeper:token")).toBe("s3cret");
    expect(existsSync(join(dataDir, "keeper", "cache.txt"))).toBe(true);

    await pm.uninstall("keeper");
    expect(await stores.secrets.get("plugin:keeper:token")).toBeUndefined();
    expect(await stores.pluginKv!.list("keeper")).toEqual([]);
    expect(existsSync(join(dataDir, "keeper"))).toBe(false);
    expect(existsSync(join(pluginsDir, "keeper"))).toBe(false);
  });

  it("lets a failed delivery be sent again with the same dedupe key", async () => {
    const stores = createMemoryStores();
    let fail = true;
    let rt: PluginRuntime | undefined;
    const m: PluginManifest = { id: "events", name: "Events", version: "1.0.0", apiVersion: 1, entry: "./x.mjs", capabilities: ["bots:event"] };
    const pm = new PluginManager({
      pluginsDir,
      configPath,
      dataDir,
      logger: silent,
      clock,
      inline: [{ manifest: m, plugin: { setup() {}, start(r) { rt = r; } } }],
    });
    pm.attachRuntime({
      ...runtime,
      dedupe: stores.pluginDedupe,
      bots: {
        ...runtime.bots,
        deliverPluginEvent: async (_bot, author) => {
          if (fail) throw new Error("no such bot");
          expect(author).toMatchObject({ instruction: "知らせて", instructionBy: "plugin" });
          return "i2";
        },
      },
    });
    await pm.load();
    await pm.startAll();
    const input = { botId: "alice", sourceName: "X", instruction: "知らせて", payload: "p", dedupeKey: "k1" };
    await expect(rt!.bots.deliverEvent(input)).rejects.toThrow("no such bot");
    fail = false;
    expect(await rt!.bots.deliverEvent(input)).toEqual({ accepted: true, inboxId: "i2" });
    expect(await rt!.bots.deliverEvent(input)).toEqual({ accepted: false, reason: "duplicate" });
  });
});
