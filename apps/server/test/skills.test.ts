import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fauxAssistantMessage, fauxToolCall, registerFauxProvider, type FauxProviderRegistration } from "@mariozechner/pi-ai";
import type { Stores } from "@karakuri/core";
import { createMemoryStores } from "@karakuri/store-memory";
import { commandTools, MxcSandbox, type CommandSandbox, type SandboxSpec } from "@karakuri/tools-command";
import { createApp } from "../src/app.js";
import { SESSION_COOKIE } from "../src/auth/oidc.js";
import { MemoryAuthSessionStore } from "../src/auth/sessions.js";
import { createContainer } from "../src/container.js";

const ORIGIN = "http://karakuri.test";
const silent = { debug() {}, info() {}, warn() {}, error() {} };
const md = (d: string, body = "手順") => `---\nname: x\ndescription: ${d}\n---\n\n${body}\n`;

describe("skills", () => {
  let root: string;
  let data: string;
  let stores: Stores;
  let faux: FauxProviderRegistration;
  let c: ReturnType<typeof createContainer>;
  let sandbox: CommandSandbox | undefined;
  let token: string;
  let app: ReturnType<typeof createApp>;
  let seen: any[];

  const boot = async (s?: CommandSandbox, window = 50_000) => {
    sandbox = s;
    stores = createMemoryStores();
    const authSessions = new MemoryAuthSessionStore();
    c = createContainer(
      {
        host: "127.0.0.1", port: 0, dataDir: data, dbPath: ":memory:", logLevel: "error", secretKey: Buffer.alloc(32), publicUrls: [ORIGIN],
        oidc: { issuer: "http://idp.invalid", clientId: "x", scopes: "openid email", allowedEmails: ["me@example.com"], sessionTtlMs: 3600_000, allowInsecure: true },
        webDir: "/nonexistent", localProviders: [],
      },
      { stores, authSessions, logger: silent, toolDrivers: s ? [commandTools({ sandbox: s, workRoot: join(root, "work"), protectedPaths: [data, join(data, "master.key")], skillsDir: join(data, "skills") })] : [] },
    );
    await stores.providers.upsert({ id: "p", kind: "faux-skills", baseUrl: "http://faux.invalid" } as never);
    await stores.models.upsert({ id: "m", providerId: "p", modelId: "faux-1", name: "m", contextWindow: window, maxTokens: 1000, reasoning: false, input: ["text"] } as never);
    if (s && !(await stores.toolProviders.get("command"))) {
      await c.tools.create({ id: "command", kind: "command", name: "コマンド実行" });
      await c.tools.refresh("command");
    }
    app = createApp({ ...c, logger: silent, version: "test" });
    ({ token } = await authSessions.create({ sub: "u1", email: "me@example.com" }, 3600_000));
  };
  const request = (method: string, path: string, body?: string | FormData | Uint8Array<ArrayBuffer>, headers: Record<string, string> = {}) =>
    app.request(path, { method, headers: { origin: ORIGIN, cookie: `${SESSION_COOKIE}=${token}`, ...headers }, ...(body === undefined ? {} : { body }) });
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await request(method, path, body === undefined ? undefined : JSON.stringify(body), { "content-type": "application/json" });
    const text = await r.text();
    return { status: r.status, json: text ? JSON.parse(text) : undefined };
  };
  const bot = (o: object = {}) => c.config.putAgent({ id: "a", name: "秘書", modelId: "m", systemPrompt: "", thinkingLevel: "off", ...o } as never, { kind: "bot" });
  const withCommand = { tools: [{ providerId: "command", include: ["run_command"], settings: {}, policies: { run_command: { action: "allow", rules: [] } } }] };
  /** 道具を順に呼ばせて、結果の文を返す */
  const act = async (...calls: [string, object][]): Promise<string[]> => {
    const replies: any[] = calls.map(([n, a]) => fauxAssistantMessage([fauxToolCall(n, a as never)], { stopReason: "toolUse" }));
    faux.setResponses(Array.from({ length: calls.length + 5 }, () => (ctx: any) => (seen.push(JSON.parse(JSON.stringify({ system: ctx.systemPrompt, tools: ctx.tools ?? [] }))), replies.shift() ?? fauxAssistantMessage("済み"))) as any);
    const before = (await c.bots.listMessages("a", { limit: 200 } as never)).messages.length;
    await c.bots.send("a", { text: "やって" });
    await vi.waitFor(async () => expect(await stores.inbox.listOpen()).toEqual([]), 10_000);
    const { messages } = await c.bots.listMessages("a", { limit: 200 } as never);
    expect(JSON.stringify(messages.at(-1))).toContain("済み");
    return messages.slice(before).filter((m) => m.role === "tool").flatMap((m) => m.parts.flatMap((p) => (p.type === "toolResult" ? [p.content.map((x) => (x.type === "text" ? x.text : "")).join("")] : [])));
  };
  const toolOf = (i = -1) => seen.at(i)?.tools?.find((t: any) => t.name === "read_skill");

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "karakuri-")));
    data = join(root, "data");
    mkdirSync(data);
    seen = [];
    faux = registerFauxProvider({ api: "faux-skills", provider: "p", models: [{ id: "faux-1" }], tokensPerSecond: 100000 });
  });
  afterEach(async () => {
    faux.unregister();
    await sandbox?.close();
    rmSync(root, { recursive: true, force: true });
  });

  it("starts empty, and adds nothing for bots without skills", async () => {
    await boot();
    expect((await call("GET", "/v1/skills")).json).toEqual({ root: join(data, "skills"), skills: [] });
    await bot();
    await act();
    expect(toolOf()).toBeUndefined();
    await call("PUT", "/v1/agents/a/skills", { skills: ["gone"] });
    await act();
    expect(toolOf()).toBeUndefined();
  });

  it("manages skills through the API", async () => {
    await boot();
    await bot();
    expect((await call("POST", "/v1/skills", { name: "memo", content: "bad" })).status).toBe(400);
    const made = await call("POST", "/v1/skills", { name: "memo", content: md("メモ") });
    expect(made).toMatchObject({ status: 201, json: { name: "memo", description: "メモ", scripts: false, usedBy: [], files: [], skipped: [] } });
    expect((await call("POST", "/v1/skills", { name: "memo", content: md("メモ") })).status).toBe(409);

    const edited = await call("PUT", "/v1/skills/memo", { content: md("新しい"), revision: made.json.revision });
    expect(edited.json.description).toBe("新しい");
    expect((await call("PUT", "/v1/skills/memo", { content: md("古い"), revision: made.json.revision })).status).toBe(409);
    expect((await call("PUT", "/v1/skills/memo", { content: "bad" })).status).toBe(400);
    expect((await call("GET", "/v1/skills/memo")).json.content).toBe(md("新しい"));

    expect((await request("PUT", "/v1/skills/memo/files/scripts/a.py", "print(1)")).status).toBe(200);
    const file = await request("GET", "/v1/skills/memo/files/scripts/a.py");
    expect([await file.text(), file.headers.get("content-type"), file.headers.get("x-content-type-options")]).toEqual(["print(1)", "text/plain; charset=utf-8", "nosniff"]);
    expect((await request("PUT", "/v1/skills/memo/files/scripts/a.py", "print(2)", { "if-match": '"old"' })).status).toBe(409);
    expect((await request("PUT", "/v1/skills/memo/files/scripts/a.py", "print(2)", { "if-match": file.headers.get("etag")! })).status).toBe(200);
    for (const p of ["..%2F..%2Fevil", "%2Fetc%2Fevil", ".x"]) expect((await request("PUT", `/v1/skills/memo/files/${p}`, "x")).status, p).toBe(400);
    expect(existsSync(join(data, "evil"))).toBe(false);
    expect((await request("DELETE", "/v1/skills/memo/files/SKILL.md")).status).toBe(400);

    expect((await call("PUT", "/v1/agents/a/skills", { skills: ["memo", "memo"] })).json).toMatchObject({ name: "秘書", skills: ["memo"] });
    expect((await call("GET", "/v1/skills")).json.skills).toMatchObject([{ name: "memo", usedBy: ["秘書"], scripts: true }]);
    // 省略した更新では、選択が消えない
    await bot({ name: "改名" });
    expect((await stores.agents.get("a"))!.skills).toEqual(["memo"]);
    expect((await call("DELETE", "/v1/skills/memo")).json.error.message).toContain("改名");
    await call("PUT", "/v1/agents/a/skills", { skills: [] });
    expect((await request("DELETE", "/v1/skills/memo/files/scripts/a.py")).status).toBe(204);
    expect((await request("DELETE", "/v1/skills/memo")).status).toBe(204);
    expect((await call("GET", "/v1/skills/memo")).status).toBe(404);
  });

  it("takes a whole folder as multipart", async () => {
    await boot();
    const f = new FormData();
    f.set("name", "pdf");
    f.set("SKILL.md", new File([md("PDF")], "SKILL.md"));
    f.set("scripts/read.py", new File(["#!/usr/bin/env python3\n"], "read.py"));
    f.set("references/日本語.md", new File(["資料"], "x.md"));
    f.set(".git/HEAD", new File(["x"], "HEAD"));
    const r = await request("POST", "/v1/skills", f);
    expect(r.status).toBe(201);
    expect(await r.json()).toMatchObject({ files: [{ path: "references/日本語.md" }, { path: "scripts/read.py" }], skipped: [".git/HEAD"] });
    expect(readFileSync(join(data, "skills/pdf/references/日本語.md"), "utf8")).toBe("資料");
    expect((await request("POST", "/v1/skills", new Uint8Array(23 * 1024 * 1024), { "content-type": "multipart/form-data; boundary=x", "content-length": String(23 * 1024 * 1024) })).status).toBe(400);
  });

  it("lists only the chosen skills in the tool, and lets the bot read all of them", async () => {
    await boot(undefined, 20_000);
    const long = Array.from({ length: 1500 }, (_, i) => `${i} 行目の手順`).join("\n");
    await c.skills.add("long", [{ path: "SKILL.md", data: Buffer.from(md("長い", long)) }, { path: "references/a.md", data: Buffer.from("資料A") }, { path: "bin.dat", data: new Uint8Array([0, 255]) }]);
    await c.skills.add("other", [{ path: "SKILL.md", data: Buffer.from(md("ほか")) }]);
    await bot({ skills: ["long", "gone"] });

    const [first, ref, dir, other, bin, up] = await act(
      ["read_skill", { name: "long" }], ["read_skill", { name: "long", file: "references/a.md" }], ["read_skill", { name: "long", file: "references/" }],
      ["read_skill", { name: "other" }], ["read_skill", { name: "long", file: "bin.dat" }], ["read_skill", { name: "long", file: "../other/SKILL.md" }],
    );
    expect(toolOf().description).toContain("- long: 長い");
    expect(toolOf().description).not.toMatch(/other|gone/);
    expect(seen.at(-1).system).not.toContain("手順書");
    expect(first).toMatch(/^0 行目の手順/);
    expect(first).toContain("[付属のファイル: bin.dat、references/a.md]");
    expect(first).not.toContain("フォルダ:");
    expect([ref, dir]).toEqual(["資料A", "references/a.md"]);
    for (const x of [other, bin, up]) expect(x).not.toContain("手順");
    // ファイルを変えなければ、説明は変わらない
    expect(new Set(seen.map((s) => JSON.stringify(s.tools))).size).toBe(1);

    // 続きをたどると、抜けなく最後まで読める
    let all = "";
    for (let start: number | undefined = 0; start !== undefined; ) {
      const [r]: string[] = await act(["read_skill", { name: "long", start }]);
      expect(r).not.toContain("省略：");
      all += r!.split("\n\n[")[0]!.replace(/\n$/, "") + "\n";
      const next = /start: (\d+) で続き/.exec(r!);
      start = next ? Number(next[1]) : undefined;
    }
    expect(all.trim()).toBe(long);
  }, 20_000);

  it("keeps answering when a chosen skill breaks", async () => {
    await boot();
    await c.skills.add("s", [{ path: "SKILL.md", data: Buffer.from(md("x")) }]);
    await bot({ skills: ["s"] });
    writeFileSync(join(data, "skills/s/SKILL.md"), "broken");
    await act();
    expect(toolOf()).toBeUndefined();
    expect((await call("GET", "/v1/skills")).json.skills[0].error).toContain("先頭");
    // 画面から直せる
    expect((await call("PUT", "/v1/skills/s", { content: md("直した") })).status).toBe(200);
    await act();
    expect(toolOf().description).toContain("直した");
  });

  it("opens the data folder to commands only as far as the chosen skills", async () => {
    const specs: SandboxSpec[] = [];
    const fake: CommandSandbox = { check: async () => {}, close: async () => {}, start: async (s) => (specs.push(s), { done: Promise.resolve({ exitCode: 0, timedOut: false }), kill() {} }) };
    await boot(fake);
    await c.skills.add("s", [{ path: "SKILL.md", data: Buffer.from(md("x")) }]);
    await c.skills.add("other", [{ path: "SKILL.md", data: Buffer.from(md("x")) }]);
    writeFileSync(join(data, "karakuri.db"), "DB");
    await bot(withCommand);
    await act(["run_command", { command: "ls" }]);
    expect(specs[0]!.denyPaths).toContain(data);
    await c.config.setSkills("a", ["s"]);
    const dir = join(data, "skills/s");
    await act(["run_command", { command: "ls", cwd: dir }], ["run_command", { command: "ls", cwd: join(data, "skills/other") }]);
    expect(specs).toHaveLength(2);
    expect(specs[1]).toMatchObject({ cwd: dir, readPaths: ["/opt/homebrew", dir] });
    expect(specs[1]!.denyPaths).not.toContain(data);
    expect(specs[1]!.denyPaths).toEqual(expect.arrayContaining([join(data, "master.key"), join(data, "karakuri.db")]));
    expect(specs[1]!.denyPaths.filter((p) => p.includes("/skills"))).toEqual([]);

    // データを含むフォルダは選べない。スキルの置き場所も
    for (const p of [root, data, join(data, "skills"), dir]) for (const key of ["readPaths", "writePaths"]) await expect(bot({ tools: [{ ...withCommand.tools[0], settings: { [key]: [p] } }] }), `${key} ${p}`).rejects.toThrow();
    const a = (await stores.agents.get("a"))!;
    await stores.agents.upsert({ ...a, tools: [{ ...a.tools[0]!, settings: { ...a.tools[0]!.settings, readPaths: [root] } }] });
    expect((await act(["run_command", { command: "ls" }]))[0]).toContain("データを含むフォルダ");
    expect(specs).toHaveLength(2);
  });

  it.skipIf(process.platform !== "darwin")("runs a skill's script in the real sandbox without exposing the data", async () => {
    await boot(new MxcSandbox());
    await c.skills.add("s", [{ path: "SKILL.md", data: Buffer.from(md("x")) }, { path: "scripts/hi.sh", data: Buffer.from("#!/bin/sh\necho hi from skill\n") }]);
    await c.skills.add("other", [{ path: "SKILL.md", data: Buffer.from(md("OTHER-BODY")) }]);
    for (const f of ["master.key", "karakuri.db"]) writeFileSync(join(data, f), "CANARY");
    mkdirSync(join(data, "skills/.venv/bin"), { recursive: true });
    writeFileSync(join(data, "skills/.venv/bin/mytool"), "#!/bin/sh\necho from venv\n", { mode: 0o755 });
    await bot({ ...withCommand, skills: ["s"] });
    const dir = join(data, "skills/s");
    const [read, out] = await act(
      ["read_skill", { name: "s" }],
      ["run_command", { cwd: dir, command: `./scripts/hi.sh; mytool; cat ${data}/master.key ${data}/karakuri.db ${data}/skills/other/SKILL.md; ls ${data}; echo x > ${dir}/w && echo WROTE; echo x > ${data}/skills/.venv/bin/w && echo WROTE; mv ${dir} ${dir}2 && echo MOVED; true` }],
    );
    expect(read).toContain(`[フォルダ: ${dir}`);
    expect(out).toContain("hi from skill");
    expect(out).toContain("from venv");
    expect(out).not.toMatch(/CANARY|OTHER-BODY|WROTE|MOVED/);
    expect(existsSync(dir)).toBe(true);
  }, 20_000);
});
