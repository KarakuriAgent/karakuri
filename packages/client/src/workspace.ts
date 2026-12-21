// 作業フォルダ（ファイラー）の、画面に依らない部分
import type { BotView, ToolProviderView } from "./api";

/** 作業フォルダを持つ道具（コマンドとファイル）を選んでいる Bot か */
export const hasWorkspace = (bot: BotView, providers: Pick<ToolProviderView, "id" | "kind">[]) =>
  bot.tools.some((b) => providers.find((p) => p.id === b.providerId)?.kind === "command" && typeof b.settings?.workDir === "string");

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
