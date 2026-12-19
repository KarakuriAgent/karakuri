// 全体のイベント（GET /v1/events）につなぎ続ける
import { ApiError, type Api, type ServerEvent } from "./api";
import type { NetworkPort, PresencePort } from "./ports";

/** "ready" はつながった（つなぎ直した）合図。状態を読み直す */
export type StreamEvent = ServerEvent | "ready";

/** サーバーは 15 秒ごとに何か送る。これより長く途絶えたら、切れたとみなす */
export const SILENCE_MS = 40_000;
const CHECK_MS = 10_000;
const MAX_BACKOFF_MS = 15_000;

/**
 * 切れたら、間を空けてつなぎ直す。見えるようになったときと、ネットワークが戻ったときは、すぐ確かめる。
 * 401 なら止める（ログインし直すまで、つながらないため）
 */
export function connectEvents(
  deps: { api: Pick<Api, "events">; presence: PresencePort; network: NetworkPort },
  onEvent: (e: StreamEvent) => void | Promise<void>,
): () => void {
  let stopped = false;
  let conn: AbortController | undefined;
  let last = Date.now();
  let wake: (() => void) | undefined;
  const silent = () => Date.now() - last > SILENCE_MS;
  const check = () => {
    if (!deps.presence.visible()) return;
    if (silent()) conn?.abort();
    wake?.();
  };
  const timer = setInterval(() => silent() && conn?.abort(), CHECK_MS);
  const offVisible = deps.presence.onVisibleChange((v) => v && check());
  const offOnline = deps.network.onOnline(check);

  void (async () => {
    for (let failures = 0; !stopped; failures++) {
      conn = new AbortController();
      last = Date.now();
      try {
        for await (const e of deps.api.events(conn.signal, () => (last = Date.now()))) {
          const ready = !("event" in e);
          if (ready) failures = 0;
          await onEvent(ready ? "ready" : (e as ServerEvent));
        }
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return;
      }
      conn.abort();
      if (stopped) return;
      await new Promise<void>((r) => {
        wake = r;
        setTimeout(r, Math.min(1000 * 2 ** failures, MAX_BACKOFF_MS));
      });
    }
  })();

  return () => {
    stopped = true;
    conn?.abort();
    wake?.();
    clearInterval(timer);
    offVisible();
    offOnline();
  };
}
