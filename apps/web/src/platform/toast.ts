// 画面の下に出す短い知らせ
import { useSyncExternalStore } from "react";
import type { ToastKind } from "@karakuri/client";

export type Toast = { id: number; kind: ToastKind; text: string };

let toasts: Toast[] = [];
let seq = 0;
const subs = new Set<() => void>();
const set = (next: Toast[]) => {
  toasts = next;
  for (const fn of subs) fn();
};

export function showToast(text: string, kind: ToastKind = "info") {
  const id = ++seq;
  set([...toasts, { id, kind, text }]);
  setTimeout(() => set(toasts.filter((x) => x.id !== id)), kind === "error" ? 7000 : 3500);
}

export const useToasts = () =>
  useSyncExternalStore(
    (fn) => {
      subs.add(fn);
      return () => void subs.delete(fn);
    },
    () => toasts,
  );
