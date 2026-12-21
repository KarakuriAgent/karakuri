// 作業フォルダ（ファイラー）の、画面に依らない部分
import type { AgentProfile, ToolProviderView } from "./api";

type Providers = Pick<ToolProviderView, "id" | "kind">[];

/** 作業フォルダ。持つ道具（コマンドとファイル）を選んでいなければ undefined。Bot とチャット用エージェントの両方 */
export function workDirOf(agent: Pick<AgentProfile, "tools">, providers: Providers): string | undefined {
  for (const b of agent.tools) {
    const dir = b.settings?.workDir;
    if (typeof dir === "string" && providers.find((p) => p.id === b.providerId)?.kind === "command") return dir;
  }
  return undefined;
}

export const hasWorkspace = (agent: Pick<AgentProfile, "tools">, providers: Providers) => workDirOf(agent, providers) !== undefined;

/** ファイルを扱う道具。カードから、そのファイルを作業フォルダで開く */
const FILE_TOOLS = new Set(["read_file", "write_file", "edit_file"]);

/**
 * 道具のカードの引数から、作業フォルダの中のファイルの相対パスを得る。
 * 作業フォルダの外（writePaths など）なら undefined。リンクなどの最終の確かめはサーバーがする
 */
export function workspaceFileOf(toolName: string, args: unknown, workDir: string | undefined): string | undefined {
  if (!workDir || !FILE_TOOLS.has(toolName) || !args || typeof args !== "object") return undefined;
  const raw = (args as { path?: unknown }).path;
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  const root = workDir.replace(/\/+$/, "");
  const abs = raw.startsWith("/") ? raw : `${root}/${raw}`;
  const parts: string[] = [];
  for (const x of abs.split("/")) {
    if (!x || x === ".") continue;
    if (x === "..") parts.pop();
    else parts.push(x);
  }
  const norm = `/${parts.join("/")}`;
  // macOS のファイル名は、大文字と小文字を区別しない
  if (!norm.toLowerCase().startsWith(`${root.toLowerCase()}/`)) return undefined;
  return norm.slice(root.length + 1);
}

/** 相対パスをつなぐ。根は "" */
export const joinPath = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);
export const parentPath = (path: string) => path.split("/").slice(0, -1).join("/");
export const baseName = (path: string) => path.split("/").pop() ?? path;

/** 根からの各階層。パンくずに使う */
export const pathCrumbs = (path: string): { name: string; path: string }[] =>
  path ? path.split("/").map((name, i, xs) => ({ name, path: xs.slice(0, i + 1).join("/") })) : [];

/** 画面で入力された名前を確かめる。おかしければ理由を返す */
export function badFileName(name: string): string | undefined {
  const n = name.trim();
  if (!n) return "名前を入れてください";
  if (n.split("/").some((x) => x === "" || x === "." || x === "..")) return "名前に使えない形です";
  return undefined;
}

const IMAGE = /\.(png|jpe?g|webp|gif)$/i;
export const isImageName = (name: string) => IMAGE.test(name);

/** 画面で文字として開くのは、この大きさまで */
export const MAX_TEXT_VIEW_BYTES = 2_000_000;
