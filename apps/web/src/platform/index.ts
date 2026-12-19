// Web の ClientPlatform。ブラウザの機能には、ここ（platform/）からだけ触る
import { createClient, type ClientPlatform, type KeyValueStore } from "@karakuri/client";
import { api } from "../lib/api";
import { avatarColor } from "../lib/avatar";
import { refreshPush } from "../lib/push";
import { navigate } from "../lib/router";
import { webAuth, webHttp } from "./http";
import { webNetwork, webPresence } from "./presence";
import { showToast } from "./toast";

/** Web では、秘密の値も localStorage に置く（今は秘密の値を置いていない） */
const webStorage: KeyValueStore = {
  get: async (key) => localStorage.getItem(key) ?? undefined,
  set: async (key, value) => localStorage.setItem(key, value),
  delete: async (key) => localStorage.removeItem(key),
};

export const webPlatform: ClientPlatform = {
  http: webHttp,
  auth: webAuth,
  storage: webStorage,
  presence: webPresence,
  network: webNetwork,
  push: { refresh: refreshPush },
  navigate,
  toast: showToast,
  avatarColor: (image) => avatarColor(image),
};

export const webClient = createClient(webPlatform, api);
