// Web の通信と認証。Cookie（krk_session）で、同じ場所の API を呼ぶ
import type { AuthPort, HttpPort } from "@karakuri/client";

export const webHttp: HttpPort = {
  baseUrl: "",
  credentials: "same-origin",
  fetch: (url, init) => fetch(url, init),
};

export function redirectToLogin() {
  location.href = `/auth/login?returnTo=${encodeURIComponent(location.pathname + location.search)}`;
}

export const webAuth: AuthPort = {
  headers: () => ({}),
  unauthorized: redirectToLogin,
};
