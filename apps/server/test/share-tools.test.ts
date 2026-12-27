import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Stores, ToolProviderRuntime } from "@karakuri/core";
import { createMemoryStores } from "@karakuri/store-memory";
import { commandTools, ShareService, shareTools, workDirName, type CommandSandbox, type SandboxSpec } from "@karakuri/tools-command";

const none = {} as ToolProviderRuntime;

describe("sharing files between bots", () => {
  let root: string;
  let stores: Stores;
  let service: ShareService;
  let specs: SandboxSpec[];
  let command: ReturnType<typeof commandTools>;
  const work = (id: string, ...p: string[]) => join(root, "work", id, ...p);

  const use = async (driver: "share" | "command", id: string, tool: string, args: object): Promise<string> => {
    const shares = await service.access((await stores.agents.get(id))!);
    const settings = await command.binding!.parse({}, id);
    const r = await (driver === "share" ? shareTools(service) : command).execute(none, tool, args, {
      runId: "r", sessionId: "s", callId: "c", agentId: id, settings, agentSecret: async () => undefined, ...(shares ? { shares } : {}),
    });
    return (r.content[0] as { text: string }).text;
  };
  const share = async (id: string, args: object) => {
    const text = await use("share", id, "share_file", args);
    return { text, path: /パス: (.+)/.exec(text)![1]!, id: /ID: (.+)/.exec(text)![1]! };
  };

  beforeEach(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "karakuri-share-")));
    mkdirSync(work("owner"), { recursive: true });
    mkdirSync(join(root, "data"));
    stores = createMemoryStores();
    await stores.groups.upsert({ id: "g2", name: "別", order: 1, leadBotId: "lead2", createdAt: "" });
    for (const [id, groupId] of [["owner", "main"], ["peer", "main"], ["third", "main"], ["boss", "main"], ["other", "g2"], ["lead2", "g2"]] as const)
      await stores.agents.upsert({ id, name: `${id}さん`, kind: "bot", groupId, modelId: "m", thinkingLevel: "off", systemPrompt: "", tools: [], skills: [] } as never);
    await stores.settings.update({ mainBotId: "boss" });
    let n = 0;
    service = new ShareService({
      stores, workRoot: join(root, "work"), workDir: async () => undefined, denied: () => [join(root, "data"), work("owner", "dir", "denied")],
      ids: { next: (p) => `${p}_${++n}` }, clock: { now: () => new Date(1_800_000_000_000 + n * 1000) },
    });
    specs = [];
    const sandbox: CommandSandbox = {
      check: async () => {}, close: async () => {},
      start: async (spec) => (specs.push(spec), { done: Promise.resolve({ exitCode: 0, timedOut: false }), kill() {} }),
    };
    command = commandTools({ sandbox, workRoot: join(root, "work"), sharedRoot: service.root, protectedPaths: [join(root, "data")] });
    writeFileSync(work("owner", "a.txt"), "もと\n");
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("shares a copy read-only with the whole group by default", async () => {
    const s = await share("owner", { path: "a.txt" });
    expect(s.text).toContain("相手: グループの全員、権限: 読むだけ");
    expect(s.path).toBe(join(root, "work/_shared/main/a.txt/a.txt"));
    expect(await use("command", "peer", "read_file", { path: s.path })).toContain("もと");
    await expect(use("command", "peer", "write_file", { path: s.path, content: "x" })).rejects.toThrow("読むだけ");
    await expect(use("command", "other", "read_file", { path: s.path })).rejects.toThrow("使えるフォルダの外");
    await expect(use("command", "lead2", "read_file", { path: s.path })).rejects.toThrow("使えるフォルダの外");
    for (const id of ["owner", "boss"]) await use("command", id, "write_file", { path: s.path, content: `${id}\n` });
    expect(readFileSync(s.path, "utf8")).toBe("boss\n");
    expect(readFileSync(work("owner", "a.txt"), "utf8")).toBe("もと\n");
  });

  it("limits a share to the chosen bots, by id or name, and lets them write when allowed", async () => {
    const s = await share("owner", { path: "a.txt", to: ["peerさん", "peer"], access: "write" });
    await use("command", "peer", "write_file", { path: s.path, content: "peer\n" });
    await expect(use("command", "third", "read_file", { path: s.path })).rejects.toThrow("使えるフォルダの外");
    expect(await use("share", "third", "list_shares", {})).toBe("使える共有はありません");
    expect(await use("share", "peer", "list_shares", {})).toContain(s.id);
    for (const to of [["other"], ["nobody"], ["owner"], []]) await expect(use("share", "owner", "share_file", { path: "a.txt", to })).rejects.toThrow();
  });

  it("lets only the owner and the main bot change or end a share", async () => {
    const s = await share("owner", { path: "a.txt", to: ["peer"], access: "write" });
    await expect(use("share", "peer", "change_share", { share_id: s.id, end: true })).rejects.toThrow("共有した Bot とメインの Bot だけ");
    await expect(use("share", "third", "change_share", { share_id: s.id, to: ["third"] })).rejects.toThrow("見つかりません");
    await expect(use("share", "lead2", "change_share", { share_id: s.id, end: true })).rejects.toThrow("見つかりません");
    await use("share", "owner", "change_share", { share_id: s.id, access: "read" });
    await expect(use("command", "peer", "write_file", { path: s.path, content: "x" })).rejects.toThrow("読むだけ");
    await use("share", "boss", "change_share", { share_id: s.id, to: ["all"] });
    expect(await use("command", "third", "read_file", { path: s.path })).toContain("もと");
    await use("share", "boss", "change_share", { share_id: s.id, end: true });
    expect(existsSync(join(service.root, "main/a.txt"))).toBe(false);
    expect(existsSync(work("owner", "a.txt"))).toBe(true);
    expect(await stores.shares.list()).toEqual([]);
  });

  it("follows the current group and main bot", async () => {
    const s = await share("owner", { path: "a.txt" });
    await stores.agents.upsert({ ...(await stores.agents.get("peer"))!, groupId: "g2" });
    await expect(use("command", "peer", "read_file", { path: s.path })).rejects.toThrow("使えるフォルダの外");
    await stores.settings.update({ mainBotId: "third" });
    await expect(use("command", "boss", "write_file", { path: s.path, content: "x" })).rejects.toThrow("読むだけ");
    await use("command", "third", "write_file", { path: s.path, content: "x" });
  });

  it("refuses what is outside the work folder and leaves out secrets and links", async () => {
    writeFileSync(join(root, "data/secret.txt"), "s");
    mkdirSync(work("owner", "dir", "denied"), { recursive: true });
    mkdirSync(work("owner", "dir", "sub"));
    for (const [f, t] of [["ok.txt", "1"], ["sub/ok2.txt", "2"], [".env", "K=1"], ["denied/x.txt", "x"]] as const) writeFileSync(work("owner", "dir", f), t);
    symlinkSync(join(root, "data"), work("owner", "dir", "link"));
    symlinkSync(join(root, "data/secret.txt"), work("owner", "out.txt"));
    for (const path of ["../owner", ".", "", "/etc/hosts", "out.txt", "none.txt", "dir/link/secret.txt", "dir/.env", "~"]) await expect(use("share", "owner", "share_file", { path }), path).rejects.toThrow();
    const s = await share("owner", { path: "dir" });
    expect(s.text).toContain("2 個。秘密のファイルやリンクなど 3 個は飛ばしました");
    expect(["ok.txt", "sub/ok2.txt", ".env", "denied", "link"].map((f) => existsSync(join(s.path, f)))).toEqual([true, true, false, false, false]);
    rmSync(work("owner", "dir"), { recursive: true });
    mkdirSync(work("owner", "dir"));
    await expect(use("share", "owner", "share_file", { path: "dir", name: "から" })).rejects.toThrow("共有できるファイルがありません");
    expect(existsSync(join(service.root, "main/から"))).toBe(false);
  });

  it("gives commands the shared folders too", async () => {
    const s = await share("owner", { path: "a.txt", access: "read" });
    const dir = join(service.root, "main/a.txt");
    await use("command", "peer", "run_command", { command: "cat a.txt", cwd: join(s.path, "..") });
    expect(specs[0]!.readPaths).toContain(dir);
    expect(specs[0]!.writePaths).not.toContain(dir);
    await use("command", "boss", "run_command", { command: "ls" });
    expect(specs[1]!.writePaths).toContain(join(service.root, "main"));
    await expect(use("command", "other", "run_command", { command: "ls", cwd: dir })).rejects.toThrow("使えるフォルダの中");
    // 承認の判断では、共有の中を作業の場所にできる
    expect(command.assess!("run_command", { command: "ls", cwd: dir }, await command.binding!.parse({}, "peer"))).toEqual(command.assess!("run_command", { command: "ls" }, await command.binding!.parse({}, "peer")));
  });

  it("does not follow a share that was replaced by a link, or give a new folder to the old targets", async () => {
    const s = await share("owner", { path: "a.txt", to: ["peer"] });
    const dir = join(service.root, "main/a.txt");
    renameSync(dir, `${dir}.old`);
    symlinkSync(join(root, "data"), dir);
    expect(await service.access({ id: "peer", groupId: "main" })).toBeUndefined();
    rmSync(dir);
    const again = await share("owner", { path: "a.txt", to: ["third"] });
    expect(again.path).toBe(s.path);
    await expect(use("command", "peer", "read_file", { path: again.path })).rejects.toThrow("使えるフォルダの外");
  });

  it("keeps the rights when the folder is moved, and names never leave the group folder", async () => {
    const s = await share("owner", { path: "a.txt", to: ["peer"], name: "../../外/x" });
    expect(s.path.startsWith(join(service.root, "main/"))).toBe(true);
    const [before] = await service.list("main");
    await service.move("main", `/${before!.folder}`, "まとめ/資料");
    const [after] = await service.list("main");
    expect(after).toMatchObject({ id: s.id, folder: "まとめ/資料" });
    expect(await use("command", "peer", "read_file", { path: join(after!.path, "a.txt") })).toContain("もと");
    const two = [await share("owner", { path: "a.txt" }), await share("owner", { path: "a.txt" })];
    expect(two.map((x) => x.path.split("/").at(-2))).toEqual(["a.txt", "a.txt (2)"]);
  });

  it("keeps the shared folder apart from bots", () => {
    expect(workDirName("_shared")).not.toBe("_shared");
    expect(service.root.startsWith(homedir())).toBe(false);
  });
});
