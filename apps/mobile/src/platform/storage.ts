// 小さな値の保存。秘密の値（トークン）は端末の鍵で守られた保存先に置く
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import type { KeyValueStore } from "@karakuri/client";

/** SecureStore のキーに使えない文字を置き換える */
const secureKey = (key: string) => key.replace(/[^A-Za-z0-9._-]/g, "_");

export const storage: KeyValueStore = {
  async get(key, o) {
    return (o?.secure ? await SecureStore.getItemAsync(secureKey(key)) : await AsyncStorage.getItem(key)) ?? undefined;
  },
  async set(key, value, o) {
    if (o?.secure) await SecureStore.setItemAsync(secureKey(key), value);
    else await AsyncStorage.setItem(key, value);
  },
  async delete(key, o) {
    if (o?.secure) await SecureStore.deleteItemAsync(secureKey(key));
    else await AsyncStorage.removeItem(key);
  },
};
