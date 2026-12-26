import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { extractZipSafe, installDependenciesIfNeeded, PluginManager, validateGitRef, validateGitUrl } from "../src/index.js";

const silent = { debug() {}, info() {}, warn() {}, error() {} };

/** テスト用の最小 ZIP バイナリを組み立てる（STORE / DEFLATE / symlink テスト対応） */
function buildZip(entries: { name: string; content?: string | Buffer; compress?: boolean; symlink?: boolean }[]): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, "utf8");
    const raw = e.content === undefined ? Buffer.alloc(0) : Buffer.isBuffer(e.content) ? e.content : Buffer.from(e.content, "utf8");
    const method = e.compress ? 8 : 0;
    const data = method === 8 ? deflateRawSync(raw) : raw;

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    localParts.push(lh, nameBuf, data);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE((3 << 8) | 20, 4); // UNIX
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(((e.symlink ? 0o120777 : 0o100644) << 16) >>> 0, 38);
    cd.writeUInt32LE(offset, 42);
    cdParts.push(cd, nameBuf);

    offset += lh.length + nameBuf.length + data.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

describe("plugin ZIP / Git installer & live management", () => {
  let root: string;
  let pluginsDir: string;
  let configPath: string;
  let dataDir: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "karakuri-inst-"));
    pluginsDir = join(root, "plugins");
    configPath = join(root, "plugins.json");
    dataDir = join(root, "plugin-data");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("extracts valid ZIP (including GitHub single top-dir strip & DEFLATE) and blocks unsafe ZIPs", () => {
    const githubZip = buildZip([
      {
        name: "my-plugin-main/karakuri-plugin.json",
        content: JSON.stringify({ id: "sample", name: "Sample", version: "1.0.0", apiVersion: 1, entry: "./index.mjs", capabilities: [] }),
        compress: true,
      },
      { name: "my-plugin-main/index.mjs", content: "export default { setup() {} };", compress: true },
    ]);
    const out = join(root, "out");
    extractZipSafe(githubZip, out);
    expect(existsSync(join(out, "karakuri-plugin.json"))).toBe(true);
    expect(existsSync(join(out, "index.mjs"))).toBe(true);

    // Zip Slip
    const slip = buildZip([{ name: "../escape.txt", content: "bad" }]);
    expect(() => extractZipSafe(slip, join(root, "slip"))).toThrow();

    // 絶対パス
    const abs = buildZip([{ name: "/etc/passwd", content: "bad" }]);
    expect(() => extractZipSafe(abs, join(root, "abs"))).toThrow();

    // シンボリックリンク
    const sym = buildZip([{ name: "link.mjs", content: "/etc/passwd", symlink: true }]);
    expect(() => extractZipSafe(sym, join(root, "sym"))).toThrow("シンボリックリンク");
  });

  it("validates Git URLs and refs strictly", () => {
    expect(validateGitUrl("https://github.com/KarakuriAgent/karakuri-home-assistant-plugin.git")).toBe(
      "https://github.com/KarakuriAgent/karakuri-home-assistant-plugin.git",
    );
    expect(validateGitUrl("git@github.com:KarakuriAgent/private-plugin.git")).toBe("git@github.com:KarakuriAgent/private-plugin.git");
    expect(validateGitUrl("ssh://git@github.com/KarakuriAgent/private-plugin.git")).toBe("ssh://git@github.com/KarakuriAgent/private-plugin.git");

    expect(() => validateGitUrl("file:///etc/passwd")).toThrow();
    expect(() => validateGitUrl("http://example.com/repo.git")).toThrow();
    expect(() => validateGitUrl("--upload-pack=sh")).toThrow();
    expect(() => validateGitUrl("git@host:../escape")).toThrow();

    expect(validateGitRef("main")).toBe("main");
    expect(validateGitRef("v0.1.0")).toBe("v0.1.0");
    expect(() => validateGitRef("--bad")).toThrow();
    expect(() => validateGitRef("a..b")).toThrow();
  });

  it("rejects local path specs in plugin package.json dependencies", async () => {
    const dir = join(root, "bad-dep");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ dependencies: { evil: "file:../outside" } }));
    await expect(installDependenciesIfNeeded(dir, silent)).rejects.toThrow("ローカルパス参照");
  });

  it("installs from ZIP, enforces conflict without replace, updates from Git, toggles enabled, and uninstalls live", async () => {
    let gitVersion = "1.0.0";
    let registeredKinds: string[] = [];
    const pm = new PluginManager({
      pluginsDir,
      configPath,
      dataDir,
      logger: silent,
      cloneFn: async (_url, _ref, destDir) => {
        mkdirSync(destDir, { recursive: true });
        writeFileSync(
          join(destDir, "karakuri-plugin.json"),
          JSON.stringify({ id: "gitplug", name: "GitPlug", version: gitVersion, apiVersion: 1, entry: "./index.mjs", capabilities: ["tools"] }),
        );
        writeFileSync(
          join(destDir, "index.mjs"),
          `export default {
            setup(ctx) {
              ctx.registerToolDriver({
                kind: "gitplug",
                label: "GitPlug ${gitVersion}",
                description: "",
                multiple: false,
                fields: [],
                parseConfig: (r) => r,
                discover: async () => [],
                execute: async () => ({ content: [{ type: "text", text: "${gitVersion}" }] }),
              });
            }
          };`,
        );
        return { commit: gitVersion === "1.0.0" ? "aaaaaaa1111" : "bbbbbbb2222" };
      },
      installDepsFn: async () => {},
    });
    pm.attachRuntime({
      bots: { listBots: async () => [], deliverPluginEvent: async () => "i1", postMessage: async () => "m1", updatePosted: async () => true, removePosted: async () => true, setReactions: async () => true, listPosted: async () => ({ messages: [] }), sendChannelMessage: async () => ({ inboxId: "i1", status: "queued" }), listMessages: async () => ({ messages: [], hasMore: false }) },
      hub: { subscribe: () => (async function* () {})() } as any,
      clock: { now: () => new Date("2026-12-17T00:00:00Z") },
      tools: {
        registerDriver: (d) => registeredKinds.push(d.kind),
        unregisterDriver: (k) => {
          registeredKinds = registeredKinds.filter((x) => x !== k);
        },
        ensurePluginProvider: async () => {},
        refreshByKind: async () => ({ refreshed: 0, errors: [] }),
      },
    });
    await pm.load();
    await pm.startAll();

    // 1. ZIP 導入
    const zip = buildZip([
      {
        name: "karakuri-plugin.json",
        content: JSON.stringify({ id: "zipplug", name: "ZipPlug", version: "1.0.0", apiVersion: 1, entry: "./index.mjs", capabilities: ["tools"] }),
      },
      {
        name: "index.mjs",
        content: `export default {
          setup(ctx) {
            ctx.registerToolDriver({
              kind: "zipplug",
              label: "ZipPlug",
              description: "",
              multiple: false,
              fields: [],
              parseConfig: (r) => r,
              discover: async () => [],
              execute: async () => ({ content: [] }),
            });
          }
        };`,
      },
    ]);
    const installedZip = await pm.installFromZip(zip, { filename: "zipplug.zip" });
    expect(installedZip.id).toBe("zipplug");
    expect(installedZip.status).toBe("active");
    expect(installedZip.origin?.kind).toBe("zip");
    expect(registeredKinds).toContain("zipplug");

    // 同じ ID は replace なしで 409 conflict
    await expect(pm.installFromZip(zip)).rejects.toThrow("既に導入されています");

    // 2. Git 導入 & 更新
    const installedGit = await pm.installFromGit({ gitUrl: "https://github.com/example/gitplug.git", ref: "main" });
    expect(installedGit.version).toBe("1.0.0");
    expect(installedGit.origin?.commit).toBe("aaaaaaa1111");
    expect(registeredKinds).toContain("gitplug");

    gitVersion = "2.0.0";
    const updatedGit = await pm.updateFromGit("gitplug");
    expect(updatedGit.version).toBe("2.0.0");
    expect(updatedGit.origin?.commit).toBe("bbbbbbb2222");

    // 3. 無効化 → 有効化
    const disabled = await pm.updateConfig("zipplug", { enabled: false });
    expect(disabled.status).toBe("disabled");
    expect(registeredKinds).not.toContain("zipplug");

    const enabled = await pm.updateConfig("zipplug", { enabled: true });
    expect(enabled.status).toBe("active");
    expect(registeredKinds).toContain("zipplug");

    // 4. アンインストール（実体フォルダも消える）
    await pm.uninstall("zipplug");
    expect(existsSync(join(pluginsDir, "zipplug"))).toBe(false);
    expect(registeredKinds).not.toContain("zipplug");
  });
});
