// 環境ごとの機能（ports）から、Web とアプリで共通のクライアントを組み立てる
import { createApi, type Api } from "./api";
import { createAttention, type Attention } from "./attention";
import type { ClientPlatform } from "./ports";

export interface Client {
  platform: ClientPlatform;
  api: Api;
  attention: Attention;
}

/** api を先に作っておく環境（Web）は、それを渡す */
export function createClient(platform: ClientPlatform, api: Api = createApi(platform)): Client {
  return { platform, api, attention: createAttention(platform.presence, api) };
}
