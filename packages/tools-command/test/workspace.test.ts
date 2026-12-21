import { mkdir, mkdtemp, readFile, realpath, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { Workspace } from "../src/workspace.js";

let base: string;
let root: string;
let ws: Workspace;
const enc = (s: string) => new TextEncoder().encode(s);

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "karakuri-ws-")));
  root = join(base, "work");
  await mkdir(root);
  await writeFile(join(base, "outside.txt"), "outside");
  ws = new Workspace(root);
});

describe("Workspace", () => {
  it("一覧はフォルダを先に、名前の順に返す", async () => {
    await writeFile(join(root, "b.txt"), "b");
    await mkdir(join(root, "z"));
    await writeFile(join(root, "a.txt"), "aa");
    const l = await ws.list();
    expect(l.path).toBe("");
    expect(l.root).toBe(root);
    expect(l.entries.map((e) => [e.name, e.kind, e.size])).toEqual([
      ["z", "dir", 0],
      ["a.txt", "file", 2],
      ["b.txt", "file", 1],
    ]);
  });

  it("秘密のファイルも読み書きできる", async () => {
    await writeFile(join(root, ".env"), "TOKEN=x");
    const f = await ws.read(".env");
    expect(new TextDecoder().decode(f.data)).toBe("TOKEN=x");
    expect(f.text).toBe(true);
    await ws.write(".env", enc("TOKEN=y"), { revision: f.revision });
    expect(await readFile(join(root, ".env"), "utf8")).toBe("TOKEN=y");
  });

  it("文字・画像・ほかを見分ける", async () => {
    await writeFile(join(root, "a.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0]));
    await writeFile(join(root, "a.bin"), Buffer.from([1, 0, 2]));
    await writeFile(join(root, "a.html"), "<script>alert(1)</script>");
    expect((await ws.read("a.png")).mimeType).toBe("image/png");
    expect((await ws.read("a.bin")).mimeType).toBe("application/octet-stream");
    expect((await ws.read("a.html")).mimeType).toBe("text/plain; charset=utf-8");
  });

  it("作業フォルダの外には触れない", async () => {
    await expect(ws.read("../outside.txt")).rejects.toThrow(/外/);
    await expect(ws.list("..")).rejects.toThrow(/外/);
    await expect(ws.write("../x.txt", enc("x"))).rejects.toThrow(/外/);
    await expect(ws.remove("..")).rejects.toThrow(/外/);
    await expect(ws.move("a", "../a")).rejects.toThrow(/外/);
  });

  it("外を指すリンクはたどらないが、リンクそのものは消せる", async () => {
    await symlink(join(base, "outside.txt"), join(root, "link"));
    await symlink(base, join(root, "dir"));
    await expect(ws.read("link")).rejects.toThrow(/外を指して/);
    await expect(ws.write("link", enc("x"))).rejects.toThrow(/外を指して/);
    await expect(ws.list("dir")).rejects.toThrow(/外を指して/);
    await expect(ws.write("dir/x.txt", enc("x"))).rejects.toThrow(/外を指して/);
    expect((await ws.list()).entries.find((e) => e.name === "link")?.kind).toBe("link");
    await ws.remove("link");
    expect(await readFile(join(base, "outside.txt"), "utf8")).toBe("outside");
  });

  it("中を指すリンクは読める", async () => {
    await writeFile(join(root, "a.txt"), "a");
    await symlink(join(root, "a.txt"), join(root, "b"));
    expect(new TextDecoder().decode((await ws.read("b")).data)).toBe("a");
  });

  it("開いた後に変わっていれば、上書きしない", async () => {
    await writeFile(join(root, "a.txt"), "a");
    const f = await ws.read("a.txt");
    await writeFile(join(root, "a.txt"), "changed");
    await expect(ws.write("a.txt", enc("mine"), { revision: f.revision })).rejects.toThrow(/変更されています/);
    await expect(ws.write("a.txt", enc("new"), { create: true })).rejects.toThrow(/同じ名前/);
  });

  it("書くときは親のフォルダを作る。フォルダの作成・移動・削除", async () => {
    const r = await ws.write("x/y/a.txt", enc("a"));
    expect(r.path).toBe("x/y/a.txt");
    await ws.mkdir("n");
    await expect(ws.mkdir("n")).rejects.toThrow(/同じ名前/);
    expect((await ws.move("x/y/a.txt", "n/b.txt")).path).toBe("n/b.txt");
    await expect(ws.move("x", "x/inner")).rejects.toThrow(/自分の中/);
    await ws.remove("x");
    expect((await ws.list()).entries.map((e) => e.name)).toEqual(["n"]);
    await expect(ws.remove("")).rejects.toThrow(/そのもの/);
  });
});
