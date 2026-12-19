import { useCallback, useEffect, useRef, useState } from "react";
import type { UiActionRequest, UiPage } from "../api";
import { isPageChanged, refreshMs } from "../parts";
import { useApp } from "./AppProvider";
import { useVisible } from "./attention";
import { useClient } from "./context";

/**
 * 部品で作る画面を読み、操作を送る。画面が変わったという知らせと、refreshSeconds（見えている間だけ）で読み直す。
 * 描くのは Web とアプリでそれぞれ行う
 */
export function usePartsPage(pluginId: string, pageId: string) {
  const { api } = useClient();
  const { onEvent, toast, report } = useApp();
  const visible = useVisible();
  const [page, setPage] = useState<UiPage>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  // 開いている画面が変わったら、古い答えは捨てる
  const seq = useRef(0);

  const load = useCallback(async () => {
    const my = ++seq.current;
    try {
      const { toast: _t, ...p } = await api.pluginPage(pluginId, pageId);
      if (my !== seq.current) return;
      setPage(p);
      setError(undefined);
    } catch (e) {
      if (my === seq.current) setError(e instanceof Error ? e.message : String(e));
    }
  }, [api, pluginId, pageId]);

  useEffect(() => {
    setPage(undefined);
    setError(undefined);
    void load();
  }, [load]);

  useEffect(() => onEvent((e) => (e === "ready" || isPageChanged(e, pluginId, pageId)) && void load()), [onEvent, load, pluginId, pageId]);

  const interval = refreshMs(page);
  useEffect(() => {
    if (!visible || !interval) return;
    const t = setInterval(() => void load(), interval);
    return () => clearInterval(t);
  }, [visible, interval, load]);

  /** 操作を送り、返った画面に替える。うまくいけば true */
  const act = useCallback(
    async (req: UiActionRequest): Promise<boolean> => {
      setBusy(true);
      const my = ++seq.current;
      try {
        const { toast: t, ...p } = await api.pluginPageAction(pluginId, pageId, req);
        if (my === seq.current) {
          setPage(p);
          setError(undefined);
        }
        if (t) toast(t.text, t.kind);
        return true;
      } catch (e) {
        report(e);
        return false;
      } finally {
        setBusy(false);
      }
    },
    [api, pluginId, pageId, toast, report],
  );

  return { page, error, busy, reload: load, act };
}
