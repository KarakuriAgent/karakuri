// CLI が保存した画像を拾う
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { join, sep } from "node:path";
import { sniff, type Picture } from "./common.js";

const IMAGE_FILE = /\.(png|jpe?g|webp|gif)$/i;
const MAX_BYTES = 20 * 1024 * 1024;

/** root の下で since より後にできた画像のパス。古い順 */
export async function newImages(root: string, since: number, depth = 3): Promise<string[]> {
  const found: { path: string; at: number }[] = [];
  const walk = async (dir: string, left: number) => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const path = join(dir, e.name);
      if (e.isDirectory() && left > 0) await walk(path, left - 1);
      else if (e.isFile() && IMAGE_FILE.test(e.name)) {
        const s = await stat(path).catch(() => undefined);
        // 秒単位でしか記録しないファイルシステムの分だけ、余裕を見る
        if (s && s.mtimeMs >= since - 2_000) found.push({ path, at: s.mtimeMs });
      }
    }
  };
  await walk(root, depth);
  return found.sort((a, b) => a.at - b.at).map((f) => f.path);
}

/** root の中にある画像だけを読む。CLI の返事に書かれたパスで、ほかの場所を読まされないように */
export async function readInside(root: string, path: string): Promise<Picture | undefined> {
  try {
    const [r, p] = await Promise.all([realpath(root), realpath(path)]);
    if (!p.startsWith(r + sep)) return undefined;
    if ((await stat(p)).size > MAX_BYTES) return undefined;
    const data = new Uint8Array(await readFile(p));
    const mimeType = sniff(data);
    return mimeType ? { mimeType, data } : undefined;
  } catch {
    return undefined;
  }
}

/** 文の中に書かれた、root の下の画像のパス */
export function pathsIn(text: string, root: string): string[] {
  const escaped = root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return [...text.matchAll(new RegExp(`${escaped}/[^\\s"'\`<>]+?\\.(?:png|jpe?g|webp|gif)`, "gi"))].map((m) => m[0]);
}
