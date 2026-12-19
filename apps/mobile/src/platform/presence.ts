// アプリが表に出ているか、最後に画面に触れたのはいつか
import { AppState } from "react-native";
import NetInfo from "@react-native-community/netinfo";
import type { NetworkPort, PresencePort } from "@karakuri/client";

let lastInput = Date.now();
/** 画面のいちばん外側の View の onTouchStart から呼ぶ */
export const touched = () => void (lastInput = Date.now());
AppState.addEventListener("change", (s) => s === "active" && touched());

export const mobilePresence: PresencePort = {
  visible: () => AppState.currentState === "active",
  lastInputAt: () => lastInput,
  onVisibleChange(fn) {
    const sub = AppState.addEventListener("change", (s) => fn(s === "active"));
    return () => sub.remove();
  },
};

export const mobileNetwork: NetworkPort = {
  onOnline(fn) {
    let online: boolean | null = null;
    return NetInfo.addEventListener((s) => {
      const now = s.isConnected !== false && s.isInternetReachable !== false;
      if (now && online === false) fn();
      online = now;
    });
  },
};
