import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { SDK_PACKAGE } from "./installer.js";

/** 読み込み直すたびに作る複製の置き場所（pluginsDir の中なので、コマンド実行からは守られる） */
export const RUNTIME_DIR = ".runtime";

/**
 * pluginsDir/node_modules/@karakuri/plugin-sdk に、karakuri 自身の SDK を指す中継を置く。
 * SDK は npm に出していないので、導入したプラグインはここから本体と同じものを読む（KarakuriError などが同じクラスになる）
 */
export function ensureSdkShim(pluginsDir: string): void {
  const require = createRequire(import.meta.url);
  const index = pathToFileURL(require.resolve(SDK_PACKAGE)).href;
  const ui = pathToFileURL(require.resolve(`${SDK_PACKAGE}/ui`)).href;
  const dir = join(pluginsDir, "node_modules", ...SDK_PACKAGE.split("/"));
  mkdirSync(dir, { recursive: true, mode: 0o755 });
  const note = "// karakuri が起動のたびに書き直す。手で変えないこと\n";
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: SDK_PACKAGE, private: true, type: "module", exports: { ".": "./index.js", "./ui": "./ui.js" } }, null, 2) + "\n");
  writeFileSync(join(dir, "index.js"), `${note}export * from ${JSON.stringify(index)};\n`);
  writeFileSync(join(dir, "ui.js"), `${note}export * from ${JSON.stringify(ui)};\n`);
}

/**
 * プラグインのフォルダを pluginsDir/.runtime/<id>-<gen> に複製する。
 * ESM は URL ごとに 1 度しか読まないので、更新したプラグインの中のファイルまで新しくするには、別の場所から読むしかない
 */
export function snapshotPluginDir(pluginsDir: string, id: string, srcDir: string, gen: number): string {
  const dest = join(pluginsDir, RUNTIME_DIR, `${id}-${gen}`);
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(join(pluginsDir, RUNTIME_DIR), { recursive: true, mode: 0o700 });
  cpSync(srcDir, dest, {
    recursive: true,
    // pnpm の node_modules は中を指す相対リンクなので、そのまま写す
    verbatimSymlinks: true,
    filter: (src) => basename(src) !== ".git",
  });
  return dest;
}

/** 前回の起動で残った複製を消す */
export function clearRuntimeDir(pluginsDir: string): void {
  rmSync(join(pluginsDir, RUNTIME_DIR), { recursive: true, force: true });
}
