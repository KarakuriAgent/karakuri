// 入力欄に付けた画像。付けた時点で本体の受け取り口へ送り始め、送信のときは ID だけを渡す（docs/uploads.md）。
// Web とアプリの入力欄で共有する
import { useCallback, useEffect, useRef, useState } from "react";
import type { SentAttachment } from "../api";
import { uploadFile, type UploadSource } from "../uploads";
import { useApp } from "./AppProvider";
import { useClient } from "./context";

/** 入力欄の 1 枚。data は見せるための base64（送るのは id） */
export type Attachment = SentAttachment & { key: string; /** 0〜1。id が付くまでは送っている途中 */ progress: number };

let seq = 0;

export function useAttachments() {
  const { api } = useClient();
  const { toast } = useApp();
  const [items, setItems] = useState<Attachment[]>([]);
  /** 外した（送り終わる前のものも含む）。送り終わったら本体からも消す */
  const dropped = useRef(new Set<string>());
  const live = useRef(true);
  useEffect(() => () => void (live.current = false), []);

  const patch = (key: string, change: Partial<Attachment>) => live.current && setItems((cur) => cur.map((a) => (a.key === key ? { ...a, ...change } : a)));

  /** 送り始める。preview は入力欄と、送った直後の吹き出しに出す */
  const add = useCallback(
    (src: UploadSource, preview: { mimeType: string; data: string }) => {
      const key = `a${++seq}`;
      setItems((cur) => [...cur, { key, id: "", mimeType: preview.mimeType, data: preview.data, progress: 0 }]);
      uploadFile(api, src, { onProgress: (r, size) => patch(key, { progress: size ? r / size : 1 }) }).then(
        (info) => {
          if (dropped.current.has(key)) return void api.deleteUpload(info.id).catch(() => {});
          patch(key, { id: info.id, progress: 1 });
        },
        (e) => {
          if (live.current) setItems((cur) => cur.filter((a) => a.key !== key));
          if (!dropped.current.has(key)) toast(`画像を送れませんでした：${e instanceof Error ? e.message : String(e)}`, "error");
        },
      );
    },
    [api, toast],
  );

  const remove = useCallback(
    (key: string) => {
      dropped.current.add(key);
      setItems((cur) => {
        const a = cur.find((x) => x.key === key);
        if (a?.id) void api.deleteUpload(a.id).catch(() => {});
        return cur.filter((x) => x.key !== key);
      });
    },
    [api],
  );

  /** 送ったあと。本体は使い終わったら自分で消すので、ここでは消さない */
  const clear = useCallback(() => setItems([]), []);

  /** 送れなかった入力を戻す。ID は本体に残っているので、そのまま送り直せる */
  const restore = useCallback((list: SentAttachment[] | undefined) => {
    if (!list?.length) return;
    setItems((cur) => (cur.length ? cur : list.map((a) => ({ ...a, key: `a${++seq}`, progress: 1 }))));
  }, []);

  return {
    items,
    add,
    remove,
    clear,
    restore,
    /** 送っている途中のものがある */
    uploading: items.some((a) => !a.id),
    /** 送信に付けるもの */
    ready: items.filter((a) => a.id).map(({ id, mimeType, data }) => ({ id, mimeType, data })),
  };
}
