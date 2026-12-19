// この端末の通知（FCM）。docs/mobile-app.md 7 章
// - 既定はオフ。設定でオンにしたときだけ、端末を登録する
// - 中身はサーバーが端末の鍵で暗号化して、データだけで送ってくる。ここで開いて、通知を出す
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Crypto from "expo-crypto";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import * as SecureStore from "expo-secure-store";
import * as TaskManager from "expo-task-manager";
import { Platform } from "react-native";
import { ApiError, type Api, type PushDeviceView } from "@karakuri/client";
import { findSealed, open, toBase64, type PushPayload } from "../push/payload";

const SAVED = "karakuri:push";
const INSTALL = "karakuri:install";
const ASKED = "karakuri:push-asked";
const KEY = "karakuri.push.key";
const TASK = "karakuri-push";
const CHANNEL = "default";

type Saved = { id: string };

export async function savedDevice(): Promise<Saved | undefined> {
  try {
    return JSON.parse((await AsyncStorage.getItem(SAVED)) ?? "null") ?? undefined;
  } catch {
    return undefined;
  }
}

async function installId(): Promise<string> {
  const saved = await AsyncStorage.getItem(INSTALL);
  if (saved) return saved;
  const id = `ins_${Crypto.randomUUID().replace(/-/g, "")}`;
  await AsyncStorage.setItem(INSTALL, id);
  return id;
}

const label = () => `${Device.deviceName ?? Device.modelName ?? "Android"} のアプリ`;

async function channel(): Promise<void> {
  if (Platform.OS !== "android") return;
  await Notifications.setNotificationChannelAsync(CHANNEL, { name: "返信・承認待ち", importance: Notifications.AndroidImportance.HIGH });
}

/** サーバーがアプリへの通知（FCM）に対応しているか */
export async function serverSupports(api: Api): Promise<boolean> {
  return ((await api.push()).kinds ?? []).includes("fcm");
}

async function register(api: Api, ask: boolean): Promise<PushDeviceView> {
  const perm = ask ? await Notifications.requestPermissionsAsync() : await Notifications.getPermissionsAsync();
  if (!perm.granted) throw new Error("通知が許可されていません。端末の設定で、karakuri の通知を許可してください");
  await channel();
  const { data: token } = await Notifications.getDevicePushTokenAsync();
  if (typeof token !== "string") throw new Error("通知の登録トークンを取れませんでした");
  // 鍵は、オンにするたびに作り直す
  let key = ask ? null : await SecureStore.getItemAsync(KEY);
  if (!key) {
    key = toBase64(Crypto.getRandomBytes(32));
    await SecureStore.setItemAsync(KEY, key);
  }
  const d = await api.registerPushDevice({ target: { kind: "fcm", installId: await installId(), token, key }, label: label() });
  await AsyncStorage.setItem(SAVED, JSON.stringify({ id: d.id } satisfies Saved));
  return d;
}

/** 押した操作の中で呼ぶ（許可を求めるため） */
export async function enablePush(api: Api): Promise<PushDeviceView> {
  if (!(await serverSupports(api))) throw new Error("サーバーがアプリへの通知に対応していません。サーバーに KARAKURI_FCM_SERVICE_ACCOUNT を設定してください（docs/setup.md）");
  return register(api, true);
}

/** 端末の登録を消す。サーバーに届かなくても、この端末では受け取らなくなる */
export async function disablePush(api: Api | undefined): Promise<void> {
  const saved = await savedDevice();
  await AsyncStorage.removeItem(SAVED);
  await SecureStore.deleteItemAsync(KEY);
  if (!saved || !api) return;
  await api.deletePushDevice(saved.id).catch((e) => {
    if (!(e instanceof ApiError && e.status === 404)) throw e;
  });
}

/**
 * 開くたびに、登録が生きているか確かめて直す（トークンは変わることがある）。
 * ほかの端末から消されていたら、戻さずにオフにする。直せなかったときだけ、伝える文を返す
 */
export async function refreshPush(api: Api): Promise<string | undefined> {
  const saved = await savedDevice();
  if (!saved) return undefined;
  let devices: PushDeviceView[];
  try {
    devices = (await api.push()).devices;
  } catch {
    return undefined; // つながらないだけなら、次に開いたときにやり直す
  }
  if (!devices.some((d) => d.id === saved.id)) {
    await disablePush(undefined);
    return "この端末への通知は、登録が消されたため止まっています。設定からオンに戻せます";
  }
  try {
    await register(api, false);
    return undefined;
  } catch (e) {
    if (e instanceof ApiError || e instanceof TypeError) return undefined;
    await disablePush(api).catch(() => {});
    return "この端末への通知が止まっています。設定の「一般」からオンに戻してください";
  }
}

/** ログインした最初の 1 回だけ、オンにするかを尋ねる。尋ねるべきなら true */
export async function shouldAsk(api: Api): Promise<boolean> {
  if (await AsyncStorage.getItem(ASKED)) return false;
  if (await savedDevice()) return false;
  const ok = await serverSupports(api).catch(() => false);
  if (ok) await AsyncStorage.setItem(ASKED, "1");
  return ok;
}

// ── 受け取ったとき ─────────────────────────────────────

async function show(p: PushPayload): Promise<void> {
  await channel();
  // 同じ tag は置き換える
  await Notifications.scheduleNotificationAsync({ identifier: p.tag, content: { title: p.title, body: p.body, data: { path: p.path } }, trigger: Platform.OS === "android" ? { channelId: CHANNEL } : null });
}

/** 届いたデータを開いて、通知を出す。こちら宛てでないものは無視する */
export async function receive(data: unknown): Promise<void> {
  const sealed = findSealed(data);
  if (!sealed) return;
  const key = await SecureStore.getItemAsync(KEY);
  if (!key) return; // オフにしたあとに届いたもの
  const p = open(key, sealed);
  if (p) await show(p);
}

/** アプリが裏にあるときや閉じているときも受け取る。起動のいちばん最初（index.ts）で呼ぶ */
export function definePushTask(): void {
  TaskManager.defineTask(TASK, async ({ data, error }) => {
    if (!error) await receive(data).catch(() => {});
  });
  void Notifications.registerTaskAsync(TASK).catch(() => {});
  Notifications.setNotificationHandler({
    handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
  });
}

/** 通知から開く会話。押されたものだけ */
export function pathOf(r: Notifications.NotificationResponse | null | undefined): string | undefined {
  const path = (r?.notification.request.content.data as { path?: unknown } | undefined)?.path;
  return typeof path === "string" && path.startsWith("/") && !path.startsWith("//") ? path : undefined;
}

/** 会話を開いたら、その会話の通知を端末から消す */
export async function clearFor(path: string): Promise<void> {
  for (const n of await Notifications.getPresentedNotificationsAsync()) {
    if ((n.request.content.data as { path?: unknown } | undefined)?.path === path) await Notifications.dismissNotificationAsync(n.request.identifier);
  }
}
