import { describe, expect, it } from "vitest";
import { hasWorkspace, workDirOf, workspaceFileOf } from "../src/workspace";

const W = "/Users/me/karakuri-work/a";

describe("workspaceFileOf", () => {
  it("作業フォルダの中のファイルを、相対パスにする", () => {
    expect(workspaceFileOf("write_file", { path: "docs/plan.md" }, W)).toBe("docs/plan.md");
    expect(workspaceFileOf("read_file", { path: "./a/../b.txt" }, W)).toBe("b.txt");
    expect(workspaceFileOf("edit_file", { path: `${W}/x.md` }, W)).toBe("x.md");
    expect(workspaceFileOf("edit_file", { path: "/users/ME/karakuri-work/a/x.md" }, W)).toBe("x.md");
  });

  it("外のファイル・ほかの道具・形のおかしい引数では出さない", () => {
    expect(workspaceFileOf("write_file", { path: "/Users/me/other/x.md" }, W)).toBeUndefined();
    expect(workspaceFileOf("write_file", { path: "../b/x.md" }, W)).toBeUndefined();
    expect(workspaceFileOf("write_file", { path: `${W}-2/x.md` }, W)).toBeUndefined();
    expect(workspaceFileOf("write_file", { path: W }, W)).toBeUndefined();
    expect(workspaceFileOf("run_command", { path: "x" }, W)).toBeUndefined();
    expect(workspaceFileOf("write_file", { path: 1 }, W)).toBeUndefined();
    expect(workspaceFileOf("write_file", { path: "x" }, undefined)).toBeUndefined();
  });
});

describe("workDirOf", () => {
  const providers = [{ id: "command", kind: "command" }, { id: "web", kind: "web" }];
  it("コマンドとファイルの道具の設定から取る", () => {
    expect(workDirOf({ tools: [{ providerId: "web", include: [], settings: { workDir: "/x" } }, { providerId: "command", include: ["read_file"], settings: { workDir: W } }] }, providers)).toBe(W);
    expect(hasWorkspace({ tools: [{ providerId: "web", include: [], settings: { workDir: "/x" } }] }, providers)).toBe(false);
  });
});
