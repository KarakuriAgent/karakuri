// この端末で通知を受け取る（Web Push）
import { useEffect } from "react";
import { api, ApiError, type PushDeviceView } from "./api";
import { useVisible } from "@karakuri/client/react";
import { navigate } from "./router";

const KEY = "karakuri:push";
type Saved = { id: string; endpoint: string };

/** この端末でオンにした登録 */
export function savedDevice(): Saved | undefined {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null") ?? undefined;
  } catch {
    return undefined;
  }
}

export type PushSupport = "ok" | "insecure" | "ios-home" | "unsupported" | "denied";

export function pushSupport(): PushSupport {
  if (!window.isSecureContext) return "insecure";
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    return isIos() && !matchMedia("(display-mode: standalone)").matches ? "ios-home" : "unsupported";
  }
  return Notification.permission === "denied" ? "denied" : "ok";
}

/** iPad は Mac を名乗る */
const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

export function deviceLabel(ua = navigator.userAgent, touch = navigator.maxTouchPoints > 1): string {
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) || (/Macintosh/.test(ua) && touch) ? "iPad" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Macintosh/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "端末";
  const browser = /Edg/.test(ua) ? "Edge" : /SamsungBrowser/.test(ua) ? "Samsung Internet" : /Firefox|FxiOS/.test(ua) ? "Firefox" : /Chrome|CriOS/.test(ua) ? "Chrome" : /Safari/.test(ua) ? "Safari" : undefined;
  return browser ? `${os} の ${browser}` : os;
}

/** 押した操作の中で呼ぶ（許可を求めるため） */
export async function enablePush(): Promise<PushDeviceView> {
  if ((await Notification.requestPermission()) !== "granted") throw new Error("通知が許可されませんでした。ブラウザの設定を確認してください");
  const { publicKey } = await api.push();
  return subscribe(publicKey);
}

/** 端末の登録を消す。サーバーに届かなくても、この端末では受け取らなくなる */
export async function disablePush(): Promise<void> {
  const saved = savedDevice();
  localStorage.removeItem(KEY);
  if (!saved) return;
  await drop();
  await remove(saved.id);
}

/**
 * 開くたびに、登録が生きているか確かめて直す。
 * ほかの端末から消されていたら、戻さずにオフにする。直せなかったときだけ、伝える文を返す
 */
export async function refreshPush(): Promise<string | undefined> {
  const saved = savedDevice();
  if (!saved || pushSupport() === "insecure") return undefined;
  const { publicKey, devices } = await api.push();
  const sub = await (await navigator.serviceWorker?.getRegistration("/"))?.pushManager.getSubscription();
  if (sub?.endpoint === saved.endpoint && !devices.some((d) => d.id === saved.id)) {
    localStorage.removeItem(KEY);
    await drop();
    return "この端末への通知は、登録が消されたため止まっています。設定からオンに戻せます";
  }
  try {
    if (Notification.permission !== "granted") throw new Error("許可されていません");
    const d = await subscribe(publicKey);
    if (d.id !== saved.id) await remove(saved.id);
    return undefined;
  } catch (e) {
    // つながらないだけなら、次に開いたときにやり直す
    if (e instanceof ApiError || e instanceof TypeError || (e as Error).name === "AbortError") return undefined;
    await disablePush().catch(() => {});
    return "この端末への通知が止まっています。設定の「一般」からオンに戻してください";
  }
}

async function subscribe(publicKey: string | undefined): Promise<PushDeviceView> {
  if (!publicKey) throw new Error("サーバーが通知に対応していません");
  await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
  const { pushManager } = await navigator.serviceWorker.ready;
  let sub = await pushManager.getSubscription();
  // サーバーの鍵が変わると、前の登録には送れない
  if (sub && encode(sub.options.applicationServerKey) !== publicKey) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
  const { endpoint, keys } = sub.toJSON();
  const d = await api.registerPushDevice({ target: { kind: "web", endpoint: endpoint!, keys: { p256dh: keys!.p256dh!, auth: keys!.auth! } }, label: deviceLabel() });
  localStorage.setItem(KEY, JSON.stringify({ id: d.id, endpoint: endpoint! } satisfies Saved));
  return d;
}

const encode = (b: ArrayBuffer | null) => (b ? btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") : "");

async function drop(): Promise<void> {
  const reg = await navigator.serviceWorker?.getRegistration("/");
  await (await reg?.pushManager.getSubscription())?.unsubscribe().catch(() => false);
}

async function remove(id: string): Promise<void> {
  await api.deletePushDevice(id).catch((e) => {
    if (!(e instanceof ApiError && e.status === 404)) throw e;
  });
}

/** 通知を押したとき、開いている画面の会話を切り替える */
export function listenForOpen(): void {
  navigator.serviceWorker?.addEventListener("message", (e) => {
    const { type, path } = (e.data ?? {}) as { type?: string; path?: string };
    if (type === "open" && path?.startsWith("/") && path !== location.pathname) navigate(path);
  });
  navigator.serviceWorker?.startMessages();
}

/** 会話を開いたら、その会話の通知を端末から消す */
export function useClearNotifications(path: string | undefined): void {
  const visible = useVisible();
  useEffect(() => {
    if (!path || !visible) return;
    void (async () => {
      const reg = await navigator.serviceWorker?.getRegistration("/");
      for (const n of (await reg?.getNotifications()) ?? []) {
        const url = (n.data as { url?: string } | null)?.url;
        if (url && new URL(url).pathname === path) n.close();
      }
    })().catch(() => {});
  }, [path, visible]);
}
