// リソースの変更を見張る。新しい仕様では専用の線（subscriptions/listen）、古い仕様では resources/subscribe
import type { WatchEvents } from "@karakuri/core";
import type { Connection } from "./connections.js";
import { Unwatchable } from "./failures.js";

const TIMEOUT_MS = 30_000;
/** 黙って切れた線に気づくため、古い仕様では定期的に確かめる */
const PING_EVERY_MS = 5 * 60_000;

export const isModern = (c: Connection) => c.client.getProtocolEra() === "modern";

/** 切れるか、signal で止めるまで戻らない */
export async function watchResources(conn: Connection, uris: string[], on: WatchEvents, signal: AbortSignal): Promise<void> {
  const { client, gone } = conn;
  const caps = client.getServerCapabilities();
  const unsupported = () => new Unwatchable("このサーバーは、リソースの変更の知らせに対応していません");
  if (!isModern(conn) && !caps?.resources?.subscribe) throw unsupported();

  const stop = AbortSignal.any([signal, gone]);
  const listener = (uri: string) => {
    if (!stop.aborted) on.updated(uri);
  };
  conn.watchers.add(listener);
  try {
    if (isModern(conn)) {
      const sub = await client.listen({ resourceSubscriptions: uris, ...(caps?.tools?.listChanged ? { toolsListChanged: true } : {}) }, { timeout: TIMEOUT_MS, signal: stop });
      try {
        const ok = new Set(sub.honoredFilter.resourceSubscriptions);
        const missing = uris.filter((u) => !ok.has(u));
        if (missing.length === uris.length) throw unsupported();
        if (missing.length) throw new Unwatchable(`見張れないリソースがあります：${missing.join("、")}`);
        on.ready();
        await Promise.race([sub.closed, aborted(stop)]);
      } finally {
        void sub.close().catch(() => {});
      }
      return;
    }
    for (const uri of uris) await client.subscribeResource({ uri }, { timeout: TIMEOUT_MS, signal: stop });
    on.ready();
    let failed: unknown;
    const ping = setInterval(() => {
      client.ping({ timeout: TIMEOUT_MS }).catch((e) => {
        failed = e;
        conn.lose();
      });
    }, PING_EVERY_MS);
    ping.unref();
    try {
      await aborted(stop);
    } finally {
      clearInterval(ping);
      if (!gone.aborted) for (const uri of uris) void client.unsubscribeResource({ uri }, { timeout: TIMEOUT_MS }).catch(() => {});
    }
    if (failed && !signal.aborted) throw failed;
  } catch (e) {
    if (!signal.aborted) throw e;
  } finally {
    conn.watchers.delete(listener);
  }
}

const aborted = (s: AbortSignal) => new Promise<void>((r) => (s.aborted ? r() : s.addEventListener("abort", () => r(), { once: true })));
