// 画面を見ているか。見ているものは、端末に通知しない
import { useEffect, useState } from "react";
import { api } from "./api";

/** 開いたまま席を離れた画面を「見ている」としないための、操作からの時間 */
const ACTIVE_MS = 2 * 60_000;

let lastInput = Date.now();
const touch = () => void (lastInput = Date.now());
for (const type of ["pointerdown", "pointermove", "keydown", "wheel", "touchmove"]) window.addEventListener(type, touch, { capture: true, passive: true });
document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && touch());

export const isWatching = () => document.visibilityState === "visible" && Date.now() - lastInput < ACTIVE_MS;

/** 見たもの（実行・承認・質問の ID）を伝える。失敗しても、通知が届くだけ */
export function reportSeen(ids: (string | undefined)[]): void {
  const known = ids.filter((id) => id !== undefined).slice(0, 100);
  if (known.length && isWatching()) api.notificationsSeen(known).catch(() => {});
}

/** 出している承認と質問を、見たと伝える */
export function useSeen(items: { id: string }[]): void {
  const key = items.map((x) => x.id).join(" ");
  useEffect(() => {
    if (key) reportSeen(key.split(" "));
  }, [key]);
}

/** 画面が見えているか。裏にある間は既読にしない */
export function useVisible(): boolean {
  const [visible, setVisible] = useState(document.visibilityState === "visible");
  useEffect(() => {
    const on = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  return visible;
}
