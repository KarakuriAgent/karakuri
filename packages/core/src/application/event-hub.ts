import type { ServerEvent } from "../domain/types.js";
import { AsyncQueue } from "../util/async-queue.js";

/** 読み出しが止まった接続にためる上限。超えたら切断し、クライアントの再接続に任せる */
const MAX_BACKLOG = 10_000;

/**
 * 全チャットのイベントをまとめて配信する。過去分のリプレイはしない。
 * 接続直後のクライアントは、チャットの activeRunId と /v1/runs/:runId/events で追いつく。
 */
export class EventHub {
  private readonly queues = new Set<AsyncQueue<ServerEvent>>();

  publish(e: ServerEvent): void {
    for (const q of this.queues) {
      if (q.size >= MAX_BACKLOG) {
        this.queues.delete(q);
        q.close();
      } else q.push(e);
    }
  }

  /** 呼んだ時点から購読が始まる */
  subscribe(signal: AbortSignal): AsyncIterable<ServerEvent> {
    const q = new AsyncQueue<ServerEvent>();
    this.queues.add(q);
    const stop = () => {
      this.queues.delete(q);
      q.close();
    };
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
    return q;
  }
}
