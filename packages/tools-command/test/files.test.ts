import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolProviderRuntime } from "@karakuri/core";
import { commandTools, FILE_TOOL_NAMES, findSecretFiles, isSecretName, type CommandSandbox } from "../src/index.js";

const none = {} as ToolProviderRuntime;

describe("isSecretName", () => {
  it("knows the usual places for secrets, but not samples", () => {
    for (const n of [".env", ".env.local", ".ENV.production", ".envrc", "server.pem", "tls.key", "id_ed25519", ".npmrc", ".git-credentials", "credentials.json", "secrets.yaml", ".ssh", ".aws"]) expect(isSecretName(n), n).toBe(true);
    for (const n of [".env.example", ".env.sample", "id_ed25519.pub", "env.ts", "keys.md", "README.md", "monkey", "package.json"]) expect(isSecretName(n), n).toBe(false);
  });
});

describe("file tools", () => {
  let root: string;
  let work: string;
  let sandbox: CommandSandbox & { denied: string[][] };
  let tools: ReturnType<typeof commandTools>;
  const settings = (raw: Record<string, unknown> = {}) => tools.binding!.parse({ workDir: work, ...raw }, "a");
  const call = async (tool: string, args: object, o: { settings?: Record<string, unknown>; secrets?: Record<string, string>; skills?: string[]; maxResultTokens?: number } = {}) => {
    const r = await tools.execute(none, tool, args, {
      runId: "r", sessionId: "s", callId: "c", agentId: "a",
      settings: o.settings ?? (await settings()),
      agentSecret: async (n) => o.secrets?.[n],
      ...(o.skills ? { skills: { readPaths: o.skills } } : {}),
      ...(o.maxResultTokens ? { maxResultTokens: o.maxResultTokens } : {}),
    });
    return (r.content[0] as { text: string }).text;
  };

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "karakuri-")));
    work = join(root, "work");
    for (const d of ["work/src", "work/node_modules/x", "docs", "outside", "data/skills/s1", "data/db"]) mkdirSync(join(root, d), { recursive: true });
    writeFileSync(join(work, "a.txt"), "one\ntwo\nthree\n");
    writeFileSync(join(work, "src/main.ts"), "const token = 1;\nexport {};\n");
    writeFileSync(join(work, "node_modules/x/i.ts"), "const token = 2;\n");
    writeFileSync(join(work, ".env"), "TOKEN=CANARY\n");
    writeFileSync(join(root, "docs/d.md"), "# docs token\n");
    writeFileSync(join(root, "outside/o.txt"), "CANARY");
    writeFileSync(join(root, "data/skills/s1/SKILL.md"), "skill");
    writeFileSync(join(root, "data/db/x"), "CANARY");
    symlinkSync(join(root, "outside/o.txt"), join(work, "link.txt"));
    symlinkSync(join(work, ".env"), join(work, "plain"));
    sandbox = { denied: [], check: vi.fn(async () => {}), close: vi.fn(async () => {}), start: async (spec) => (sandbox.denied.push(spec.denyPaths), { done: Promise.resolve({ exitCode: 0, timedOut: false }), kill: () => {} }) };
    tools = commandTools({ sandbox, workRoot: root, protectedPaths: [join(root, "data")] });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("offers the file tools with read-only ones allowed", async () => {
    const list = await tools.discover(none, new AbortController().signal);
    expect(list.filter((t) => /file/.test(t.name)).map((t) => [t.name, t.defaultAction])).toEqual([["read_file", "allow"], ["write_file", "auto"], ["edit_file", "auto"], ["find_files", "allow"], ["search_files", "allow"]]);
    expect(list.slice(3).map((t) => t.name)).toEqual(FILE_TOOL_NAMES);
    const s = await settings({ readPaths: [join(root, "docs")] });
    const text = tools.binding!.describe!("read_file", s)!;
    for (const w of [work, join(root, "docs"), ".env"]) expect(text).toContain(w);
  });

  it("reads with line numbers, in parts", async () => {
    expect(await call("read_file", { path: "a.txt" })).toBe("1\tone\n2\ttwo\n3\tthree\n[a.txt：3 行のうち 1〜3 行目]");
    expect(await call("read_file", { path: join(work, "a.txt"), offset: 2, limit: 1 })).toBe("2\ttwo\n[a.txt：3 行のうち 2〜2 行目。続きは offset=3 で読めます]");
    await expect(call("read_file", { path: "a.txt", offset: 9 })).rejects.toThrow("行数");
    await expect(call("read_file", { path: "none.txt" })).rejects.toThrow("見つかりません");
  });

  it("hides the bot's secret values in what it reads", async () => {
    const s = await settings({ env: [{ name: "KEY", secret: true }] });
    writeFileSync(join(work, "log.txt"), "key=supersecretvalue\n");
    expect(await call("read_file", { path: "log.txt" }, { settings: s, secrets: { KEY: "supersecretvalue" } })).toContain("key=[秘密: KEY]");
  });

  it("writes and edits only where writing is allowed", async () => {
    expect(await call("write_file", { path: "new/b.txt", content: "x\ny\n" })).toBe("作りました: new/b.txt（3 行）");
    expect(await call("edit_file", { path: "new/b.txt", old_text: "y", new_text: "z" })).toBe("直しました: new/b.txt（1 か所）");
    expect(readFileSync(join(work, "new/b.txt"), "utf8")).toBe("x\nz\n");
    await expect(call("edit_file", { path: "a.txt", old_text: "nothing", new_text: "x" })).rejects.toThrow("見つかりません");
    writeFileSync(join(work, "c.txt"), "a a");
    await expect(call("edit_file", { path: "c.txt", old_text: "a", new_text: "b" })).rejects.toThrow("2 か所");
    await call("edit_file", { path: "c.txt", old_text: "a", new_text: "b", replace_all: true });
    expect(readFileSync(join(work, "c.txt"), "utf8")).toBe("b b");

    const s = await settings({ readPaths: [join(root, "docs")] });
    expect(await call("read_file", { path: join(root, "docs/d.md") }, { settings: s })).toContain("docs token");
    await expect(call("write_file", { path: join(root, "docs/d.md"), content: "x" }, { settings: s })).rejects.toThrow("読むだけ");
    expect(readFileSync(join(root, "docs/d.md"), "utf8")).toBe("# docs token\n");
  });

  it("shows images as images, and saves files of the conversation", async () => {
    const png = Buffer.from("89504e470d0a1a0a00000001", "hex");
    writeFileSync(join(work, "p.dat"), png);
    writeFileSync(join(work, "x.bin"), Buffer.from([1, 0, 2]));
    const run = async (tool: string, args: object) =>
      tools.execute(none, tool, args, { runId: "r", sessionId: "s", callId: "c", agentId: "a", settings: await settings(), agentSecret: async () => undefined, file: async (id) => (id === "file_1" ? { id, sessionId: "s", name: id, mimeType: "image/png", data: new Uint8Array(png), createdAt: "" } : undefined) });
    expect((await run("read_file", { path: "p.dat" })).content[1]).toEqual({ type: "image", mimeType: "image/png", data: png.toString("base64") });
    await expect(run("read_file", { path: "x.bin" })).rejects.toThrow("テキストのファイルではありません");
    writeFileSync(join(work, "big.png"), Buffer.concat([png, Buffer.alloc(4 * 1024 * 1024)]));
    await expect(run("read_file", { path: "big.png" })).rejects.toThrow("大きすぎます");

    await run("write_file", { path: "img/a.png", file_id: "file_1" });
    expect(readFileSync(join(work, "img/a.png"))).toEqual(png);
    await expect(run("write_file", { path: "b.png", file_id: "file_2" })).rejects.toThrow("見つかりません");
    await expect(run("write_file", { path: "b.png", file_id: "file_1", content: "x" })).rejects.toThrow("どちらか");
    await expect(run("write_file", { path: "b.png" })).rejects.toThrow("content か file_id");
    await expect(run("write_file", { path: "link.txt", file_id: "file_1" })).rejects.toThrow("使えるフォルダの外");
    expect(await run("write_file", { path: "empty.txt", content: "" })).toBeTruthy();
  });

  it("never leaves the allowed folders, even through links", async () => {
    for (const [tool, args] of [
      ["read_file", { path: join(root, "outside/o.txt") }],
      ["read_file", { path: "../outside/o.txt" }],
      ["read_file", { path: "link.txt" }],
      ["write_file", { path: "link.txt", content: "x" }],
      ["write_file", { path: join(root, "outside/n.txt"), content: "x" }],
      ["find_files", { path: join(root, "outside") }],
      ["search_files", { query: "CANARY", path: join(root, "outside") }],
    ] as const)
      await expect(call(tool, args), `${tool} ${JSON.stringify(args)}`).rejects.toThrow("使えるフォルダの外");
    expect(readFileSync(join(root, "outside/o.txt"), "utf8")).toBe("CANARY");
  });

  it("keeps out of karakuri's data, but reads the chosen skills", async () => {
    const s = await settings();
    await expect(call("read_file", { path: join(root, "data/db/x") }, { settings: s, skills: [join(root, "data/skills/s1")] })).rejects.toThrow("使えるフォルダの外");
    expect(await call("read_file", { path: join(root, "data/skills/s1/SKILL.md") }, { settings: s, skills: [join(root, "data/skills/s1")] })).toContain("skill");
    expect(await call("find_files", { path: join(root, "data/skills/s1") }, { settings: s, skills: [join(root, "data/skills/s1")] })).toContain("SKILL.md");
  });

  it("never touches secret files, by name or through a link", async () => {
    for (const [tool, args] of [
      ["read_file", { path: ".env" }],
      ["read_file", { path: "plain" }],
      ["write_file", { path: ".env", content: "x" }],
      ["write_file", { path: ".ssh/config", content: "x" }],
      ["edit_file", { path: ".env", old_text: "TOKEN", new_text: "X" }],
      ["search_files", { query: "TOKEN", path: ".env" }],
    ] as const)
      await expect(call(tool, args), `${tool} ${JSON.stringify(args)}`).rejects.toThrow("秘密");
    expect(readFileSync(join(work, ".env"), "utf8")).toBe("TOKEN=CANARY\n");
    expect(await call("find_files", {})).not.toContain(".env");
    expect(await call("search_files", { query: "CANARY" })).toBe("見つかりませんでした");
  });

  it("finds files by name and lines by text, skipping node_modules", async () => {
    expect((await call("find_files", {})).split("\n")).toEqual(["a.txt", "link.txt", "node_modules/", "plain", "src/", "src/main.ts"]);
    expect(await call("find_files", { pattern: "*.ts" })).toBe("src/main.ts");
    expect(await call("find_files", { pattern: "*.ts", path: "node_modules" })).toBe("node_modules/x/i.ts");
    expect(await call("search_files", { query: "TOKEN", ignore_case: true })).toBe("src/main.ts:1: const token = 1;");
    expect(await call("search_files", { query: "token", glob: "*.md" })).toBe("見つかりませんでした");
    expect(await call("search_files", { query: "two", path: "a.txt" })).toBe("a.txt:2: two");
  });

  it("makes commands unable to open secret files in the allowed folders", async () => {
    mkdirSync(join(work, "src/.ssh"));
    writeFileSync(join(work, "src/.ssh/id_rsa"), "x");
    writeFileSync(join(work, "node_modules/x/.env"), "x");
    const s = await settings({ readPaths: [join(root, "docs")] });
    await tools.execute(none, "run_command", { command: "ls" }, { runId: "r", sessionId: "s", callId: "c", agentId: "a", settings: s, agentSecret: async () => undefined });
    const denied = sandbox.denied[0]!;
    expect(denied).toEqual(expect.arrayContaining([join(work, ".env"), join(work, "src/.ssh")]));
    expect(denied).not.toContain(join(work, "src/.ssh/id_rsa"));
    expect(await findSecretFiles([work], [])).toEqual([join(work, ".env"), join(work, "src/.ssh")]);
  });
});
