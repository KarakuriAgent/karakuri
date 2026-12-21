// 許可したフォルダの中をたどる。ファイルの道具の検索と、コマンドの前の秘密のファイル探しで使う
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { invalid } from "@karakuri/core";
import { isSecretName } from "./catalog.js";
import { isInside } from "./settings.js";

/** 中が大きく、秘密のファイルを置く場所でもないので入らない。path で直接指したときは、その中を探す */
export const SKIPPED_DIRS: readonly string[] = ["node_modules", ".git"];
/** 1 回にたどる数の上限 */
export const MAX_WALK_ENTRIES = 200_000;

export interface WalkEntry {
  path: string;
  dir: boolean;
}

export interface WalkOptions {
  /** 入らない場所（常に禁止の場所） */
  denied(path: string): boolean;
  /** 見つけた秘密のファイルとフォルダ。中には入らない */
  onSecret?(path: string): void;
  signal?: AbortSignal;
  /** 上限まで来たら true にして止まる */
  budget: { left: number; exhausted?: boolean };
}

/** 名前の順に深さ優先でたどる。リンクはたどらない（指す先は、そこがあるフォルダとして別に調べる） */
export async function* walk(root: string, o: WalkOptions): AsyncGenerator<WalkEntry> {
  const stack: string[] = [root];
  while (stack.length) {
    o.signal?.throwIfAborted();
    const dir = stack.pop()!;
    let names;
    try {
      names = await readdir(dir, { withFileTypes: true });
    } catch {
      continue; // 消えたか、読めない
    }
    names.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const sub: string[] = [];
    for (const d of names) {
      if (--o.budget.left < 0) {
        o.budget.exhausted = true;
        return;
      }
      const path = join(dir, d.name);
      if (isSecretName(d.name)) {
        o.onSecret?.(path);
        continue;
      }
      if (o.denied(path)) continue;
      const isDir = d.isDirectory();
      yield { path, dir: isDir };
      if (isDir && !SKIPPED_DIRS.includes(d.name)) sub.push(path);
    }
    stack.push(...sub.reverse());
  }
}

/** 秘密のファイル探しでたどる数の上限。同時に読むので、100 万件で 1.5 秒ほど */
export const MAX_SCAN_ENTRIES = 1_000_000;
/** 秘密のファイル探しで、同時に読むフォルダの数 */
const SCAN_CONCURRENCY = 64;

/**
 * 許可したフォルダの中の、秘密のファイルとフォルダ。コマンドの囲いで禁止にする。
 * 囲いは名前の形では禁止できないので、実行のたびに探す。探しきれなければ実行しない
 */
export async function findSecretFiles(roots: string[], deny: string[]): Promise<string[]> {
  const found = new Set<string>();
  let left = MAX_SCAN_ENTRIES;
  const queue = [...roots];
  let active = 0;
  await new Promise<void>((done, fail) => {
    const next = () => {
      if (left < 0) return fail(invalid(`使えるフォルダの中のファイルが多すぎて、秘密のファイル（.env など）を確かめきれません（${MAX_SCAN_ENTRIES.toLocaleString("en-US")} 件まで）。Bot の設定で、使えるフォルダを絞ってください`));
      while (active < SCAN_CONCURRENCY && queue.length) {
        const dir = queue.pop()!;
        active++;
        readdir(dir, { withFileTypes: true })
          .then((names) => {
            left -= names.length;
            for (const d of names) {
              const path = join(dir, d.name);
              if (isSecretName(d.name)) found.add(path);
              else if (d.isDirectory() && !SKIPPED_DIRS.includes(d.name) && !deny.some((x) => isInside(path, x))) queue.push(path);
            }
          }, () => {}) // 消えたか、読めない
          .finally(() => {
            active--;
            next();
          });
      }
      if (!active && !queue.length) done();
    };
    next();
  });
  return [...found].sort();
}
