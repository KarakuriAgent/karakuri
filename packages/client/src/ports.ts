// Web とアプリで差し替える、環境ごとの機能。packages/client はこれ以外から、ブラウザや端末の機能に触らない

/** 通信。SSE のため、応答の本文を読みながら受け取れること */
export interface HttpPort {
  /** Web は ""（同じ場所）。アプリはサーバーの URL */
  baseUrl: string;
  fetch(url: string, init: HttpRequest): Promise<Response>;
  /** Web は "same-origin"（Cookie）。アプリは "omit" */
  credentials: "same-origin" | "include" | "omit";
}

export interface HttpRequest {
  method: string;
  headers: Record<string, string>;
  body?: string | Blob | FormData | Uint8Array<ArrayBuffer>;
  signal?: AbortSignal;
  credentials: HttpPort["credentials"];
}

export interface AuthPort {
  /** 毎回付けるヘッダー。Web は空。アプリは Authorization: Bearer krk_... */
  headers(): Promise<Record<string, string>> | Record<string, string>;
  /** 401 のとき。Web はログイン画面へ移る。アプリはトークンを消してログイン画面を出す */
  unauthorized(): void;
}

/** 小さな値の保存。秘密の値は secure に置く */
export interface KeyValueStore {
  get(key: string, o?: { secure?: boolean }): Promise<string | undefined>;
  set(key: string, value: string, o?: { secure?: boolean }): Promise<void>;
  delete(key: string, o?: { secure?: boolean }): Promise<void>;
}

/**
 * 前に読んだ応答の写し。通信が遅くても、先にこれを出して裏で読み直す（docs/mobile-app.md）。
 * 消えても困らないものだけを置く。承認・質問など、押せば動くものは置かない
 */
export interface CachePort {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
}

/** 見ているか。通知を止める判断（docs/notifications.md の 5 章）に使う */
export interface PresencePort {
  visible(): boolean;
  /** 最後に操作した時刻 */
  lastInputAt(): number;
  onVisibleChange(fn: (visible: boolean) => void): () => void;
}

export interface NetworkPort {
  /** つながり直したとき。イベントのつなぎ直しを早める */
  onOnline(fn: () => void): () => void;
}

/** この端末で通知を受け取る */
export interface PushRegistrar {
  /** 開くたびに、登録が生きているか確かめて直す。伝える文があれば返す */
  refresh(): Promise<string | undefined>;
}

export type ToastKind = "info" | "error" | "success";

export interface ClientPlatform {
  http: HttpPort;
  auth: AuthPort;
  storage: KeyValueStore;
  /** ない環境（Web）は、毎回サーバーから読む */
  cache?: CachePort;
  presence: PresencePort;
  network: NetworkPort;
  push: PushRegistrar;
  navigate(path: string): void;
  toast(text: string, kind?: ToastKind): void;
  /** アイコンの画像から、吹き出しの色を求める。できなければ undefined（ID から決めた色になる） */
  avatarColor?(image: string): Promise<string | undefined>;
}
