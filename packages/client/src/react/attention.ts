import { useEffect, useState } from "react";
import { useClient } from "./context";

/** 出している承認と質問を、見たと伝える */
export function useSeen(items: { id: string }[]): void {
  const { attention } = useClient();
  const key = items.map((x) => x.id).join(" ");
  useEffect(() => {
    if (key) attention.reportSeen(key.split(" "));
  }, [key, attention]);
}

/** 画面が見えているか。裏にある間は既読にしない */
export function useVisible(): boolean {
  const { presence } = useClient().platform;
  const [visible, setVisible] = useState(presence.visible());
  useEffect(() => presence.onVisibleChange(setVisible), [presence]);
  return visible;
}
