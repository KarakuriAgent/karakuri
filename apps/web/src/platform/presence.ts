// 画面が見えているか、最後に操作したのはいつか
import type { NetworkPort, PresencePort } from "@karakuri/client";

let lastInput = Date.now();
const touch = () => void (lastInput = Date.now());
for (const type of ["pointerdown", "pointermove", "keydown", "wheel", "touchmove"]) window.addEventListener(type, touch, { capture: true, passive: true });
document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && touch());

export const webPresence: PresencePort = {
  visible: () => document.visibilityState === "visible",
  lastInputAt: () => lastInput,
  onVisibleChange(fn) {
    const on = () => fn(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  },
};

export const webNetwork: NetworkPort = {
  onOnline(fn) {
    window.addEventListener("online", fn);
    return () => window.removeEventListener("online", fn);
  },
};
