import { useCallback, useState } from "react";
import type { CardActionRequest } from "../api";
import { useApp } from "./AppProvider";
import { useClient } from "./context";

/** 会話のカードの操作を送る。カードの変化は、メッセージの更新として届く */
export function useCard(messageId: string) {
  const { api } = useClient();
  const { toast, report } = useApp();
  const [busy, setBusy] = useState(false);
  const act = useCallback(
    async (req: CardActionRequest): Promise<boolean> => {
      setBusy(true);
      try {
        const r = await api.cardAction(messageId, req);
        if (r.toast) toast(r.toast.text, r.toast.kind);
        return true;
      } catch (e) {
        report(e);
        return false;
      } finally {
        setBusy(false);
      }
    },
    [api, messageId, toast, report],
  );
  return { act, busy };
}
