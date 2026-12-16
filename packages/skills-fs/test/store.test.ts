import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FsSkillStore } from "../src/index.js";

const bytes = (s: string) => new TextEncoder().encode(s);
const md = (d: string, body = "本文") => `---\nname: x\ndescription: ${d}\nmetadata:\n  a: [1]\n---\n\n${body}\n`;

describe("FsSkillStore", () => {
  let base: string;
  let root: string;
  let store: FsSkillStore;
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "karakuri-")));
    root = join(base, "skills");
    store = new FsSkillStore(root);
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  it("is empty before anything is added", async () => {
    expect(await store.list()).toEqual([]);
    expect(await store.venv()).toBeUndefined();
  });

  it("finds skills in folders and categories, and says why others do not work", async () => {
    put("pdf/SKILL.md", md('"PDF: read"'));
    put("cat/maps/SKILL.md", md("|\n  one\n  two"));
    put("pdf/references/inner/SKILL.md", md("inner"));
    put(".venv/x/SKILL.md", md("hidden"));
    put("a/b/c/deep/SKILL.md", md("deep"));
    put("plain/SKILL.md", "# no header");
    put("yaml/SKILL.md", "---\ndescription: [\n---\n");
    put("none/SKILL.md", "---\nname: none\n---\n");
    put("Bad Name/SKILL.md", md("x"));
    put("dup/SKILL.md", md("1"));
    put("cat/dup/SKILL.md", md("2"));
    mkdirSync(join(base, "outside/linked"), { recursive: true });
    writeFileSync(join(base, "outside/linked/SKILL.md"), md("outside"));
    symlinkSync(join(base, "outside/linked"), join(root, "linked"));
    const list = await store.list();
    expect(list.filter((s) => !s.error)).toEqual([
      { name: "maps", description: "one two", dir: join(root, "cat/maps") },
      { name: "pdf", description: "PDF: read", dir: join(root, "pdf") },
    ]);
    expect(list.filter((s) => s.error).map((s) => s.name).sort()).toEqual(["Bad Name", "dup", "dup", "none", "plain", "yaml"]);
  });

  it("adds a whole folder at once, or nothing", async () => {
    const files = [{ path: "SKILL.md", data: bytes(md("x")) }, { path: "scripts/a.sh", data: bytes("#!/bin/sh\n") }, { path: "b.md", data: bytes("b") }, { path: ".git/config", data: bytes("g") }, { path: "scripts/__pycache__/a.pyc", data: bytes("c") }];
    expect(await store.add("ok", files)).toEqual([".git/config", "scripts/__pycache__/a.pyc"]);
    expect((await store.files(join(root, "ok"))).map((f) => f.path)).toEqual(["SKILL.md", "b.md", "scripts/a.sh"]);
    expect(statSync(join(root, "ok/scripts/a.sh")).mode & 0o100).toBe(0o100);
    expect(statSync(join(root, "ok/b.md")).mode & 0o111).toBe(0);

    const main = files[0]!;
    const bad: [string, { path: string; data: Uint8Array }[]][] = [
      ["ok", [main]],
      ["../up", [main]],
      ["Upper", [main]],
      ["n1", []],
      ["n2", [{ path: "SKILL.md", data: bytes("no header") }]],
      ["n3", [main, { path: "../../evil", data: bytes("x") }]],
      ["n4", [main, { path: "/etc/evil", data: bytes("x") }]],
      ["n5", [main, { path: "a", data: bytes("x") }, { path: "a/b", data: bytes("x") }]],
      ["n6", [main, { path: "big", data: new Uint8Array(1_000_001) }]],
      ["n7", [main, ...Array.from({ length: 21 }, (_, i) => ({ path: `f${i}`, data: new Uint8Array(1_000_000) }))]],
      ["n8", [main, { path: "skill.MD", data: bytes("x") }]],
    ];
    for (const [name, fs] of bad) await expect(store.add(name, fs), name).rejects.toMatchObject({ name: "KarakuriError" });
    expect(readdirSync(root)).toEqual(["ok"]);
    expect(readdirSync(base)).toEqual(["skills"]);
  });

  it("never reads, writes or deletes outside the skill", async () => {
    put("a/SKILL.md", md("x"));
    writeFileSync(join(base, "secret"), "SECRET");
    symlinkSync(base, join(root, "a/up"));
    symlinkSync(join(base, "secret"), join(root, "a/link"));
    const dir = join(root, "a");
    for (const p of ["../../secret", join(base, "secret"), "up/secret", "link", "", ".", "x/../../../secret", ".hidden", "x\\y"]) {
      await expect(store.read(dir, p), p).rejects.toThrow();
      await expect(store.write(dir, p, bytes("x")), p).rejects.toThrow();
      await expect(store.deleteFile(dir, p), p).rejects.toThrow();
    }
    expect(readFileSync(join(base, "secret"), "utf8")).toBe("SECRET");
    expect((await store.files(dir)).map((f) => f.path)).toEqual(["SKILL.md"]);
  });

  it("edits and deletes files, but keeps SKILL.md valid", async () => {
    put("a/SKILL.md", md("x"));
    const dir = join(root, "a");
    await store.write(dir, "refs/deep/a.md", bytes("1"));
    await store.write(dir, "refs/deep/a.md", bytes("2"));
    expect(readFileSync(join(dir, "refs/deep/a.md"), "utf8")).toBe("2");
    await store.deleteFile(dir, "refs/deep/a.md");
    expect(existsSync(join(dir, "refs"))).toBe(false);
    await expect(store.write(dir, "SKILL.md", bytes("broken"))).rejects.toThrow("先頭");
    await expect(store.write(dir, "skill.md", bytes(md("y")))).rejects.toThrow("SKILL.md");
    await expect(store.deleteFile(dir, "SKILL.md")).rejects.toThrow();
    expect(readdirSync(dir)).toEqual(["SKILL.md"]);
    await store.delete(dir);
    expect(readdirSync(root)).toEqual([]);
  });
});
