import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentToolContext, ToolContext, ToolDriver, ToolProviderRuntime } from "@karakuri/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mcpCommandTools } from "../src/index.js";
import { parseEnv } from "../src/command.js";

const FIXTURE = fileURLToPath(new URL("./fixture.mjs", import.meta.url));
const ctx = { runId: "r", sessionId: "s", callId: "c", agentId: "a", settings: {}, agentSecret: async () => undefined } as ToolContext & AgentToolContext;
const signal = new AbortController().signal;
const runtime = (server: string): ToolProviderRuntime => ({ id: "x", name: "メモ", config: { server }, secret: async () => undefined, setInternalSecret: async () => true });
const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

describe("mcp-command", () => {
  let dir: string;
  let file: string;
  let d: ToolDriver;
  const write = (servers: Record<string, unknown>) => writeFileSync(file, JSON.stringify({ mcpServers: servers }), { mode: 0o600 });
  const server = (env: Record<string, string> = {}, more: object = {}) => ({ command: process.execPath, args: [FIXTURE], env, ...more });
  const call = async (name: string, tool: string) => {
    const r = await d.execute(runtime(name), tool, {}, ctx);
    const text = (r.content[0] as { text: string }).text;
    return { r, text, json: () => JSON.parse(/<external-\w+>\n([\s\S]*)\n<\/external-/.exec(text)![1]!) };
  };

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "karakuri-mcp-")));
    file = join(dir, "mcp.json");
    d = mcpCommandTools({ file });
  });
  afterEach(async () => {
    await d.close!("x");
    rmSync(dir, { recursive: true, force: true });
  });

  for (const mode of ["modern", "legacy"]) {
    it(`starts a ${mode} server without karakuri's environment, and stops it on close`, async () => {
      process.env.KARAKURI_TEST_SECRET = "do-not-pass";
      write({ memo: server({ MODE: mode, API_KEY: "given" }, { cwd: dir, roots: [dir] }) });
      expect((await d.discover(runtime("memo"), signal)).map((t) => t.name)).toEqual(["env", "die", "roots"]);
      const env = (await call("memo", "env")).json();
      delete process.env.KARAKURI_TEST_SECRET;
      expect(env).toMatchObject({ API_KEY: "given", cwd: dir });
      expect(env.KARAKURI_TEST_SECRET).toBeUndefined();
      expect(env.PATH).toContain("/opt/homebrew/bin");
      expect((await call("memo", "roots")).json().roots).toEqual([{ uri: `file://${dir}` }]);
      expect((await call("memo", "env")).json().pid).toBe(env.pid);
      await d.close!("x");
      expect(alive(env.pid)).toBe(false);
    });
  }

  it("restarts when the file changed and it is refreshed, or when it died", async () => {
    write({ memo: server({ V: "1" }) });
    await d.discover(runtime("memo"), signal);
    const first = (await call("memo", "env")).json();
    await d.discover(runtime("memo"), signal);
    expect((await call("memo", "env")).json().pid).toBe(first.pid);
    write({ memo: server({ V: "2" }) });
    await d.discover(runtime("memo"), signal);
    const second = (await call("memo", "env")).json();
    expect(second.V).toBe("2");
    expect(alive(first.pid)).toBe(false);

    const died = await call("memo", "die");
    expect(died.r.isError).toBe(true);
    expect(died.text).toContain("実行された可能性があります");
    expect((await call("memo", "env")).json().pid).not.toBe(second.pid);
  });

  it("starts only one process for calls at the same time", async () => {
    const pids = join(dir, "pids");
    write({ memo: server({ MODE: "legacy", PIDS: pids }) });
    const got = await Promise.all([1, 2, 3].map(async () => (await call("memo", "env")).json().pid));
    expect(new Set(got).size).toBe(1);
    // 仕様の確認用に、もう 1 つだけ起動して終わる
    const all = readFileSync(pids, "utf8").trim().split("\n").map(Number);
    expect(all.filter(alive)).toEqual([got[0]]);
  });

  it("explains a failed start without showing secrets", async () => {
    write({ bad: server({ FAIL: "sk-very-secret" }), none: { command: "no-such-command-karakuri" } });
    const e = await d.discover(runtime("bad"), signal).catch((x) => x as Error);
    expect((e as Error).message).toContain("起動できない key=***");
    expect((e as Error).message).not.toContain("sk-very-secret");
    await expect(d.discover(runtime("none"), signal)).rejects.toThrow("コマンドか cwd のフォルダが見つかりません");
    await expect(d.execute(runtime("none"), "env", {}, ctx)).rejects.toThrow("「メモ」につながりませんでした。操作は実行されていません");
  });

  it("offers only what is in the file, and never its contents", () => {
    const pick = () => d.fields.find((f) => f.name === "server")!;
    expect(pick().options).toEqual([]);
    expect(pick().hint).toContain(file);
    write({ memo: server({ API_KEY: "given" }), other: server() });
    expect(pick().options!.map((x) => x.value)).toEqual(["memo", "other"]);
    expect(JSON.stringify(d.fields)).not.toContain("given");
    expect(JSON.stringify(d.fields)).not.toContain("fixture");
    expect(d.parseConfig({ server: "memo", command: "rm" })).toEqual({ source: "file", server: "memo" });
    expect(d.parseConfig({ source: "file", server: "memo" })).toEqual({ source: "file", server: "memo" });
    expect(() => d.parseConfig({ server: "nothing" })).toThrow("にありません");
    expect(() => d.parseConfig({ server: "constructor" })).toThrow("にありません");

    chmodSync(file, 0o644);
    expect(pick().options).toEqual([]);
    expect(pick().hint).toContain("chmod 600");
    expect(() => d.parseConfig({ server: "memo" })).toThrow("chmod 600");
    writeFileSync(file, "{", { mode: 0o600 });
    chmodSync(file, 0o600);
    expect(() => d.parseConfig({ server: "memo" })).toThrow("JSON");
    write({ memo: { args: ["sk-secret"] } });
    expect(() => d.parseConfig({ server: "memo" })).toThrow("command がありません");
  });

  describe("entered on the screen or through the API", () => {
    const direct = (config: Record<string, unknown>, env?: string): ToolProviderRuntime => ({ id: "x", name: "メモ", config: d.parseConfig(config), secret: async (n) => (n === "env" ? env : undefined), setInternalSecret: async () => true });

    it("starts the command it was given, with env from the secret", async () => {
      const r = direct({ source: "direct", command: ` ${process.execPath} `, args: [FIXTURE], cwd: dir, roots: [dir, ""] }, "# memo\nMODE=legacy\n\nAPI_KEY = \"given=1\"\n");
      expect(r.config).toEqual({ source: "direct", command: process.execPath, args: [FIXTURE], cwd: dir, roots: [dir] });
      expect((await d.discover(r, signal)).map((t) => t.name)).toEqual(["env", "die", "roots"]);
      const env = JSON.parse(/<external-\w+>\n([\s\S]*)\n<\/external-/.exec(((await d.execute(r, "env", {}, ctx)).content[0] as { text: string }).text)![1]!);
      expect(env).toMatchObject({ MODE: "legacy", API_KEY: "given=1", cwd: dir });
    });

    it("explains a failed start without showing the secret", async () => {
      const e = await d.discover(direct({ source: "direct", command: process.execPath, args: [FIXTURE] }, "FAIL=sk-very-secret"), signal).catch((x) => x as Error);
      expect((e as Error).message).toContain("起動できない key=***");
      expect((e as Error).message).not.toContain("sk-very-secret");
    });

    it("rejects what cannot start, without echoing values", () => {
      expect(d.parseConfig({ command: "npx" })).toEqual({ source: "direct", command: "npx" });
      expect(() => d.parseConfig({ source: "direct" })).toThrow("command がありません");
      expect(() => d.parseConfig({ source: "direct", command: "npx", args: "-y" })).toThrow("args は文字列の配列");
      expect(() => d.parseConfig({ source: "direct", command: "npx", cwd: "tmp" })).toThrow("cwd は / で始まる");
      expect(() => d.parseConfig({ source: "direct", command: "npx", roots: ["tmp"] })).toThrow("roots は / で始まる");
      expect(() => d.parseConfig({ source: "shell", command: "npx" })).toThrow("登録のしかた");
      expect(() => d.checkSecret!("env", "OK=1\nsk-very-secret")).toThrow("2 行目");
      expect(() => d.checkSecret!("env", "1A=x")).toThrow("1 行目");
      expect(parseEnv("A='b c'\r\nB=\n C = d ")).toEqual({ A: "b c", B: "", C: "d" });
    });
  });
});
