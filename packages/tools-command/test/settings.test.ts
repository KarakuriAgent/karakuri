import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isInside, parseSettings, workDirName } from "../src/index.js";

let root: string;
const o = () => ({ workRoot: join(root, "work"), protectedPaths: [join(root, "data")] });
const parse = (raw: Record<string, unknown>, id = "bot") => parseSettings(raw, id, o());

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "karakuri-")));
  for (const d of ["data/sub", "docs"]) mkdirSync(join(root, d), { recursive: true });
  symlinkSync(join(root, "data"), join(root, "link"));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("command settings", () => {
  it("creates a private folder for each bot and turns the network off", async () => {
    const s = await parse({});
    expect(s).toEqual({ workDir: join(root, "work/bot"), readPaths: [], writePaths: [], network: false, env: [], danger: {}, commands: [], disabledSafe: [] });
    expect(statSync(s.workDir).mode & 0o777).toBe(0o700);
    expect(await parse(s)).toEqual(s);
  });

  it("keeps folder names apart", () => {
    expect(workDirName("a/../b")).not.toContain("/");
    expect(workDirName("..")).not.toBe("..");
    expect(workDirName("a/b")).not.toBe(workDirName("a:b"));
  });

  it("refuses protected, missing and too wide folders", async () => {
    for (const p of [join(root, "data"), join(root, "data/sub"), join(root, "link"), join(root, "DATA"), join(root, "none"), "docs", "/", "~", "/Users"]) {
      await expect(parse({ readPaths: [p] }), p).rejects.toThrow();
      await expect(parse({ workDir: p }), p).rejects.toThrow();
    }
    expect((await parse({ readPaths: [join(root, "docs"), root] })).readPaths).toEqual([join(root, "docs"), root]);
    expect(isInside(join(homedir(), "ab"), join(homedir(), "a"))).toBe(false);
  });

  it("refuses variables that could change what runs, and secret values in plain settings", async () => {
    for (const name of ["PATH", "HOME", "DYLD_INSERT_LIBRARIES", "BASH_ENV", "A B", ""]) await expect(parse({ env: [{ name }] }), name).rejects.toThrow();
    await expect(parse({ env: [{ name: "T", secret: true, value: "x" }] })).rejects.toThrow("秘密");
    await expect(parse({ env: [{ name: "T" }, { name: "T" }] })).rejects.toThrow("同じ名前");
    await expect(parse({ unknown: 1 })).rejects.toThrow();
  });
});
