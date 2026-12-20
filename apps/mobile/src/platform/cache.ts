// 前に読んだ応答の写し（CachePort）。端末の SQLite に、サーバーごとに分けて置く。消しても、次に開いたときにサーバーから読み直すだけ
import * as SQLite from "expo-sqlite";
import type { CachePort } from "@karakuri/client";

/** これを超えたら、古く使ったものから消す（バイト。画像を含む会話もあるので余裕を持たせる） */
const LIMIT = 32 * 1024 * 1024;

let opened: Promise<SQLite.SQLiteDatabase> | undefined;

function db(): Promise<SQLite.SQLiteDatabase> {
  opened ??= (async () => {
    const d = await SQLite.openDatabaseAsync("cache.db");
    await d.execAsync(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS cache (
        server TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (server, key)
      );
    `);
    return d;
  })().catch((e) => {
    opened = undefined; // 次の呼び出しで、また開いてみる
    throw e;
  });
  return opened;
}

/** 上限を超えた分を、古く使ったものから消す */
async function trim(d: SQLite.SQLiteDatabase): Promise<void> {
  await d.runAsync(
    `DELETE FROM cache WHERE rowid IN (
       SELECT rowid FROM (SELECT rowid, SUM(length(CAST(value AS BLOB))) OVER (ORDER BY updated_at DESC) AS total FROM cache) WHERE total > ?
     )`,
    [LIMIT],
  );
}

/** ログインしたサーバーの写し */
export function createCache(server: string): CachePort {
  return {
    async get<T>(key: string) {
      const d = await db();
      const row = await d.getFirstAsync<{ value: string }>("SELECT value FROM cache WHERE server = ? AND key = ?", [server, key]);
      if (!row) return undefined;
      try {
        return JSON.parse(row.value) as T;
      } catch {
        return undefined;
      }
    },
    async set(key, value) {
      const d = await db();
      await d.runAsync("INSERT OR REPLACE INTO cache (server, key, value, updated_at) VALUES (?, ?, ?, ?)", [server, key, JSON.stringify(value), Date.now()]);
      await trim(d);
    },
  };
}

/** すべてのサーバーの写しを消す（設定画面のボタンと、ログアウト） */
export async function clearCache(): Promise<void> {
  const d = await db();
  await d.runAsync("DELETE FROM cache");
  await d.execAsync("VACUUM");
}

/** 写しの大きさ（バイトのおおよそ） */
export async function cacheSize(): Promise<number> {
  const d = await db();
  const row = await d.getFirstAsync<{ n: number | null }>("SELECT SUM(length(CAST(value AS BLOB))) AS n FROM cache");
  return row?.n ?? 0;
}
