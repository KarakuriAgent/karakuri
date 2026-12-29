// ─────────────────────────────────────────────────────────────
// karakuri 外部プラグイン向け SDK（公開する型とヘルパー）
// ─────────────────────────────────────────────────────────────
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Hono } from "hono";
import type {
  AgentToolContext,
  CustomPushTarget,
  HookProvider,
  Logger,
  LoginFailure,
  PromptContributor,
  PushDevice,
  PushMessage,
  PushResult,
  PushSender,
  PushTarget,
  ResolveContext,
  RunHooks,
  RunOrigin,
  ServerEvent,
  ToolAssessment,
  ToolContext,
  ToolDefinition,
  ToolDriver,
  ToolField,
  ToolLogin,
  ToolPolicy,
  ToolProviderRuntime,
  ToolResult,
  UiActionRequest,
  UiActionResult,
  UiBlock,
  UiBlockType,
  UiField,
  MessageCard,
  UiPage,
  UiTone,
  WebPushTarget,
} from "@karakuri/core";
import { busy, conflict, externalText, invalid, KarakuriError, notFound, upstream } from "@karakuri/core";

export type {
  AgentToolContext,
  CustomPushTarget,
  HookProvider,
  Logger,
  LoginFailure,
  PromptContributor,
  PushDevice,
  PushMessage,
  PushResult,
  PushSender,
  PushTarget,
  ResolveContext,
  RunHooks,
  RunOrigin,
  ServerEvent,
  ToolAssessment,
  ToolContext,
  ToolDefinition,
  ToolDriver,
  ToolField,
  ToolLogin,
  ToolProviderRuntime,
  ToolResult,
  UiActionRequest,
  UiActionResult,
  UiBlock,
  UiBlockType,
  UiField,
  UiPage,
  UiTone,
  WebPushTarget,
};

export { busy, conflict, externalText, externalText as wrapExternalText, invalid, KarakuriError, notFound, upstream };

export const PLUGIN_API_VERSION = 1;

export const PLUGIN_CAPABILITIES = [
  "tools",
  "prompts",
  "hooks",
  "push",
  "storage",
  "secrets",
  "events:read",
  "bots:event",
  "bots:channel",
  "bots:read",
  "bots:post",
  "models",
  "tools:call",
  "http",
  "http:public",
  "ui",
] as const;

export type PluginCapability = (typeof PLUGIN_CAPABILITIES)[number];

export interface PluginUiPage {
  id: string;
  label: string;
  icon?: string;
  /** html（既定）は entry の HTML を出す。parts は registerPage の部品を Web とアプリの部品で描く */
  kind?: "html" | "parts";
  /** html のときだけ。parts には書かない */
  entry?: string;
  placement: "sidebar";
}

/** 部品で作る画面の中身を返す口 */
export interface PluginPageHandler {
  /** 開いたとき・読み直すときに呼ぶ */
  render(): PluginPage | Promise<PluginPage>;
  /** ボタン・フォーム・切り替え・一覧の項目が押されたときに呼ぶ。何も返さなければ render() を呼び直す */
  action?(req: UiActionRequest): PluginPageResult | void | Promise<PluginPageResult | void>;
}

/** 部品で作る画面 1 枚。登録した部品も使える */
export type PluginPage = Omit<UiPage, "blocks"> & { blocks: PluginBlock[] };
export type PluginPageResult = PluginPage & Pick<UiActionResult, "toast">;

export interface PluginUiSettingsTab {
  label: string;
  /** html（既定）は entry の HTML を出す。parts は registerPage(SETTINGS_PAGE_ID, ...) の部品で描く */
  kind?: "html" | "parts";
  /** html のときだけ。parts には書かない */
  entry?: string;
}

/** 部品で作る設定タブのページ ID。ui.pages では使えない */
export const SETTINGS_PAGE_ID = "settings";

export interface PluginUiManifest {
  pages?: PluginUiPage[];
  settingsTab?: PluginUiSettingsTab;
  connectDomains?: string[];
}

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  apiVersion: number;
  description?: string;
  entry: string;
  capabilities: PluginCapability[];
  ui?: PluginUiManifest;
}

export interface PluginKv {
  get<T = unknown>(key: string): Promise<T | undefined>;
  /** 1 値あたり 1 MB まで */
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<boolean>;
  list(prefix?: string): Promise<{ key: string; value: unknown; updatedAt: string }[]>;
}

export interface PluginStorage {
  readonly kv: PluginKv;
  /** このプラグイン専用のデータフォルダ（絶対パス） */
  readonly dir: string;
  /** 専用データフォルダ内の相対パスを安全に解決する。フォルダ外に出るパスは例外を投げる */
  resolvePath(rel: string): string;
}

/** 画面から送られたファイル（docs/uploads.md）。そろったものだけを、送り元のプラグインに渡す */
export interface PluginUpload {
  id: string;
  /** 送り元が付けた名前（フォルダの区切りは除いてある） */
  name: string;
  mimeType: string;
  size: number;
  /** 中身の置き場所（絶対パス）。本体のものなので書き換えない。残したいものは自分のフォルダへ写す */
  path: string;
}

/**
 * このプラグインの画面が bridge.uploads.upload で送ったファイル。
 * 使われないまま 24 時間たつと本体が消すので、残すものは写してから remove する
 */
export interface PluginUploads {
  /** 持ち主が違う・まだそろっていない・期限が切れたものは undefined */
  get(id: string): PluginUpload | undefined;
  remove(id: string): boolean;
}

export interface PluginSecrets {
  get(name: string): Promise<string | undefined>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<void>;
  has(name: string): Promise<boolean>;
}

export interface PluginBotSummary {
  id: string;
  name: string;
  groupId?: string;
  /** 設定の「プラグイン」で、使ってよい Bot に選ばれているか */
  allowed: boolean;
}

export interface PluginEventInput {
  botId: string;
  /** 画面や履歴に出す送信元の名前（例: "Home Assistant"） */
  sourceName: string;
  /** ユーザーが設定した指示や用途（あれば） */
  instruction?: string;
  /** 外部から届いた本文。自動で外部文章の囲みに入れる */
  payload: string;
  /** 同じ出来事の二重処理を防ぐキー。24 時間保持 */
  dedupeKey?: string;
}

export type PluginEventResult =
  | { accepted: true; inboxId: string }
  | { accepted: false; reason: "duplicate" | "rate_limited" };

export interface ChannelMessageInput {
  botId: string;
  /** 画面に出す窓口名（例: "Telegram"） */
  channelName: string;
  channelId: string;
  senderId: string;
  senderName?: string;
  text: string;
  images?: { mimeType: string; data: string }[];
  dedupeKey?: string;
}

export type ChannelMessageResult =
  | { accepted: true; inboxId: string; status: "started" | "queued"; runId?: string }
  | { accepted: false; reason: "duplicate" | "not_allowed" };

export interface PluginPostInput {
  botId: string;
  /** どこから来た文か。モデルに渡すときに添える */
  sourceName: string;
  /** 32,000 字まで */
  text: string;
  /** 同じ文を 2 度足さないためのキー。24 時間保持 */
  dedupeKey?: string;
  /** 発言の下に出すカード。"ui" も要る。text は通知・検索・モデル用に、カードがなくても分かる文にする */
  card?: PluginCard;
  /** システムのお知らせとして、小さく出す。新着と通知の対象にせず、モデルにも渡さない。card を付けると、text の代わりにその部品を枠なしで出す（waiting は使えない） */
  notice?: true;
  /** Bot の実行が終わるのを待たずに出す。実行がその答えを待っているとき（確認など）に使う。モデルと記憶には渡さない */
  now?: true;
}

/** 登録した部品を使う部品。name は "<プラグイン ID>/<部品>"。自分のものは部品の名前だけでよい。使えないときは fallback を出す */
export type PluginPartBlock = { type: "part"; name: string; data?: unknown; fallback: string };
/** 保存できるファイル（会話のカードだけ）。data は base64。本体が保存し、posted のカードでは id が付いた形で返る */
export type PluginFileBlock = { type: "file"; name: string; mimeType?: string; data: string };
/** 本体の部品と、登録した部品 */
export type PluginBlock = Exclude<UiBlock, { type: "card" }> | { type: "card"; title?: string; blocks: PluginBlock[] } | PluginPartBlock | PluginFileBlock;

export interface PluginCard {
  title?: string;
  blocks: PluginBlock[];
  /** ユーザーの答えを待っている。Bot の一覧に印が出る。答えが済んだら update で外す */
  waiting?: boolean;
}

export interface PluginPartOptions {
  /** ほかのプラグインにも使わせる */
  shared?: boolean;
}

/** データから、部品の並びを作る。中のボタンを押した操作は、部品を使った側のプラグインに届く */
export type PluginPartRenderer = (data: unknown) => PluginBlock[] | Promise<PluginBlock[]>;

/** 会話のカードが押されたときの操作 */
export interface PluginCardAction extends UiActionRequest {
  botId: string;
  messageId: string;
}
export type PluginCardHandler = (req: PluginCardAction) => Pick<UiActionResult, "toast"> | void | Promise<Pick<UiActionResult, "toast"> | void>;

export interface PluginPostUpdate {
  botId: string;
  messageId: string;
  text?: string;
  /** null ならカードを外す */
  card?: PluginCard | null;
  /** システムのお知らせに変える */
  notice?: true;
}

export type PluginPostResult = { accepted: true; messageId: string } | { accepted: false; reason: "duplicate" | "not_allowed" | "rate_limited" };

/** 会話の 1 件の書き手。external は本人以外が書いた文（外のサーバー・プラグインの知らせ、外部チャット） */
export type PluginMessageAuthor =
  | { type: "user" }
  | { type: "assistant" }
  | { type: "bot"; id: string; name: string; reply: boolean }
  | { type: "event"; name: string; pluginId?: string; scheduleId?: string; external: boolean }
  | { type: "channel"; name: string; senderName?: string; external: true };

/** Bot の会話の 1 件。本文の文字だけ（画像・思考・道具の呼び出しと結果は含めない） */
export interface PluginMessage {
  id: string;
  author: PluginMessageAuthor;
  text: string;
  /** karakuri が受け取った日時 */
  at: string;
  /** 画像が付いていたか（中身は渡さない） */
  hasImages?: boolean;
  /** 道具を使った返信なら、その名前 */
  tools?: string[];
}

export interface PluginHistoryQuery {
  /** 返す件数の上限。1〜100、既定 20 */
  limit?: number;
  /** この ID より前を返す（新しい方から読み進めるとき） */
  before?: string;
}

export interface PluginHistoryResult {
  /** 古い順 */
  messages: PluginMessage[];
  /** さらに前があるか。次は messages[0].id を before に渡す */
  hasMore: boolean;
}

export interface PluginBotsFacade {
  list(): Promise<PluginBotSummary[]>;
  deliverEvent(input: PluginEventInput): Promise<PluginEventResult>;
  sendChannelMessage(input: ChannelMessageInput): Promise<ChannelMessageResult>;
  /** Bot の発言を会話に足す。モデルは動かさない。実行中なら終わるまで待つ。"bots:post" が要り、allowedBots で許可した Bot だけ */
  post(input: PluginPostInput): Promise<PluginPostResult>;
  /** 自分が足した発言を書き換える。見つからなければ false。"bots:post" が要る */
  update(input: PluginPostUpdate): Promise<boolean>;
  /** 自分が足した発言を消す。見つからなければ false。"bots:post" が要る */
  remove(botId: string, messageId: string): Promise<boolean>;
  /** 会話の発言（ユーザーのものも）のリアクションを、この絵文字の並びに入れ替える。空なら外す。絵文字でないものは捨てる。見つからなければ false。"bots:post" が要り、allowedBots で許可した Bot だけ */
  react(botId: string, messageId: string, reactions: string[]): Promise<boolean>;
  /** 自分が足した発言だけを、会話の新しい方から見る。next があれば、before に渡すと続きを見られる。"bots:post" が要る */
  posted(botId: string, before?: string): Promise<{ messages: { id: string; text: string; at: string; card?: MessageCard }[]; next?: string }>;
  /** Bot の会話を読む。capabilities に "bots:read" が要り、allowedBots で許可した Bot だけ読める */
  history(botId: string, query?: PluginHistoryQuery): Promise<PluginHistoryResult>;
}

/** karakuri に登録したモデル */
export interface PluginModelSummary {
  id: string;
  name: string;
  providerId: string;
  contextWindow: number;
  maxTokens: number;
  input: ("text" | "image")[];
}

export interface PluginGenerateInput {
  /** rt.models.list() の id */
  modelId: string;
  system?: string;
  text: string;
  /** 既定 2,000。モデルの上限を超えた分は切る */
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface PluginGenerateResult {
  text: string;
  /** maxTokens で途中で切れた */
  truncated: boolean;
}

/** karakuri に登録した道具 */
export interface PluginToolSummary {
  /** call に渡す名前 */
  name: string;
  label?: string;
  /** 提供元の名前 */
  provider: string;
  description: string;
  /** JSON Schema */
  inputSchema: Record<string, unknown>;
  /** 呼べない理由 */
  unavailable?: string;
}

export interface PluginToolCallInput {
  tool: string;
  args: unknown;
  /** 承認が要るときに、カードを出す Bot。allowedBots で許可した Bot だけ。権限には影響しない */
  approvalBotId?: string;
  /** すぐに終わらない道具を待つ長さ。既定 20 秒、最大 2 分。承認が要るときは待たずに返る */
  waitMs?: number;
}

export type PluginToolOutcome =
  | { status: "done"; content: ({ type: "text"; text: string } | { type: "image"; mimeType: string; data: string })[]; isError?: boolean }
  /** 承認を待っているか、まだ動いている。callId で後から結果を取る */
  | { status: "pending"; callId: string; reason: "approval" | "running" }
  | { status: "refused"; reason: string };

/** 登録した道具を、このプラグインに許された権限で呼ぶ。"tools:call" が要る。最初はどの道具も承認が要る */
export interface PluginToolsFacade {
  list(): Promise<PluginToolSummary[]>;
  call(input: PluginToolCallInput): Promise<PluginToolOutcome>;
  /** 知らない callId は not_found。再起動すると、待っていたものは消える */
  result(callId: string, options?: { waitMs?: number }): Promise<PluginToolOutcome>;
}

export interface PluginModelsFacade {
  /** 登録したモデルの一覧。capabilities に "models" が要る */
  list(): Promise<PluginModelSummary[]>;
  /**
   * 会話とは別に、モデルを 1 回だけ使う（道具なし・思考なし）。同じプラグインの呼び出しは 1 つずつ順に動く。
   * 長すぎて入らないときは invalid（details.reason が too_long）、モデルがなければ invalid（no_model）
   */
  generate(input: PluginGenerateInput): Promise<PluginGenerateResult>;
}

export interface PluginEventsFacade {
  /** EventHub のイベントを購読する。戻り値を呼ぶと解除 */
  subscribe(handler: (event: ServerEvent) => void | Promise<void>): () => void;
  /** 実行・承認・質問の ID を、ユーザーが画面で見ていたか（1 分だけ覚える）。画面から届くまで間があるので、5 秒ほど待ってから聞く */
  seen(id: string): boolean;
}

export interface PluginRouteOptions {
  /** 公開 API（http:public）のボディ上限（バイト）。既定は 1 MB */
  maxBodyBytes?: number;
}

/** 認証付きルートでは user / authVia を参照できる */
export interface PluginAuthVariables {
  user: { sub: string; email?: string; name?: string };
  authVia: "session" | "bearer";
}

export type PluginAuthedRouter = Hono<{ Variables: PluginAuthVariables }>;

/** ブラウザから /v1/plugins/:pluginId/ws/* へ来た WebSocket 接続の情報 */
export interface PluginWebSocketRequest {
  /** /v1/plugins/:pluginId/ws から下のパス。必ず / 始まり */
  path: string;
  /** "" または "?a=b" */
  search: string;
  /** ブラウザが求めた Sec-WebSocket-Protocol */
  protocols: string[];
  user: PluginAuthVariables["user"];
}

/** 中継先。本体はブラウザとこの接続先の間でバイト列をそのまま流す */
export interface PluginWebSocketTarget {
  /** ws:// または wss:// */
  url: string;
  /** 中継先へ足すヘッダ（Authorization など）。ブラウザの Cookie と Authorization は渡さない */
  headers?: Record<string, string>;
}

export type PluginWebSocketResolver = (
  req: PluginWebSocketRequest,
) => PluginWebSocketTarget | undefined | Promise<PluginWebSocketTarget | undefined>;
export type PluginPublicRouter = Hono;

export interface PluginHelpers {
  invalid(message: string, details?: unknown): KarakuriError;
  notFound(what: string, id: string): KarakuriError;
  conflict(message: string): KarakuriError;
  upstream(message: string, details?: unknown): KarakuriError;
  externalText(body: string): string;
  verifyHmacSha256(secret: string | Uint8Array, payload: string | Uint8Array, signature: string | undefined): boolean;
}

export interface PluginSettingField extends ToolField {
  /** 未保存のときに初期値として扱う値（secret には使わない） */
  defaultValue?: string | number | boolean;
}

export interface PluginSettingsSpec {
  fields: PluginSettingField[];
  /** 正しくなければ helpers.invalid(...) を投げる */
  parse?(raw: Record<string, unknown>): Record<string, unknown>;
  /** 起動時および設定・秘密の更新時に呼ばれる */
  onChange?(values: Record<string, unknown>): Promise<void> | void;
}

export interface PluginSettingsReader {
  /** 保存済みの通常設定値（defaultValue を補完済み） */
  get(): Promise<Record<string, unknown>>;
  /** 保存済みの秘密の値（type: "secret" の項目） */
  secret(name: string): Promise<string | undefined>;
}

export interface PluginSettingsView {
  fields: PluginSettingField[];
  values: Record<string, unknown>;
  /** 保存済みの秘密の項目名一覧（値は返さない） */
  secrets: string[];
}

export interface PluginContext {
  readonly pluginId: string;
  readonly manifest: Readonly<PluginManifest>;
  readonly logger: Logger;
  /** ランタイム依存なしで使える本体提供ヘルパー */
  readonly helpers: PluginHelpers;
  /** プラグイン自身の設定を読む（registerSettings で宣言した項目） */
  readonly settings: PluginSettingsReader;
  /** capabilities に "storage" が必要 */
  readonly storage: PluginStorage;
  /** capabilities に "secrets" が必要 */
  readonly secrets: PluginSecrets;
  /** 自分の画面から送られたファイル */
  readonly uploads: PluginUploads;
  registerSettings(spec: PluginSettingsSpec): void;
  registerToolDriver(driver: ToolDriver): void;
  registerPromptContributor(contributor: PromptContributor): void;
  registerHookProvider(provider: HookProvider): void;
  registerPushSender(sender: PushSender): void;
  /** 認証付き API（/v1/plugins/:pluginId/api/*）。capabilities に "http" が必要。ルーターから見たパスは / 始まり */
  registerRoutes(build: (app: PluginAuthedRouter) => void): void;
  /** 公開 API（/webhooks/plugins/:pluginId/*）。capabilities に "http:public" が必要 */
  registerPublicRoutes(build: (app: PluginPublicRouter) => void, options?: PluginRouteOptions): void;
  /**
   * 認証付き WebSocket 中継（/v1/plugins/:pluginId/ws/*）。capabilities に "http" が必要。
   * 接続先を返すと本体が中継する。undefined なら 404、KarakuriError を投げればその状態で断る
   */
  registerWebSocketProxy(resolve: PluginWebSocketResolver): void;
  /**
   * 部品で作る画面（/v1/plugins/:pluginId/ui/:pageId）。capabilities に "ui" が必要。
   * マニフェストの ui.pages に、同じ id で kind: "parts" のページが要る。
   * 設定タブを部品で作るときは、ui.settingsTab に kind: "parts" を書き、pageId に SETTINGS_PAGE_ID（"settings"）を渡す
   */
  registerPage(pageId: string, handler: PluginPageHandler): void;
  /** 部品を登録する。"ui" が要る。カードと、部品で作る画面の中で使える */
  registerPart(name: string, render: PluginPartRenderer, options?: PluginPartOptions): void;
  /** 会話のカードが押されたときの処理。"ui" が要る。カードを変えるときは rt.bots.update を呼ぶ */
  registerCardHandler(handler: PluginCardHandler): void;
  /** 部品で作る画面が変わったことを、開いている画面に知らせる（読み直させる） */
  pageChanged(pageId: string): void;
}

export interface PluginRuntime {
  readonly pluginId: string;
  readonly manifest: Readonly<PluginManifest>;
  readonly logger: Logger;
  readonly settings: PluginSettingsReader;
  readonly storage: PluginStorage;
  readonly secrets: PluginSecrets;
  readonly uploads: PluginUploads;
  readonly bots: PluginBotsFacade;
  readonly events: PluginEventsFacade;
  readonly models: PluginModelsFacade;
  readonly tools: PluginToolsFacade;
  /** ctx.pageChanged と同じ */
  pageChanged(pageId: string): void;
}

export interface KarakuriPlugin {
  /** 拡張の登録（起動時、HTTP サーバー起動前・サービス開始前） */
  setup(ctx: PluginContext): Promise<void> | void;
  /** 全サービス準備完了後に呼ぶ（常駐接続やポーリングの開始など） */
  start?(rt: PluginRuntime): Promise<void> | void;
  /** サーバー終了時の後片付け */
  stop?(): Promise<void> | void;
}

export interface PluginLogLine {
  at: string;
  level: "debug" | "info" | "warn" | "error";
  message: string;
  data?: Record<string, unknown>;
}

export type PluginStatus = "active" | "disabled" | "degraded" | "failed";

export interface PluginOrigin {
  kind: "zip" | "git";
  url?: string;
  ref?: string;
  /** Git のリポジトリの中で、プラグインを置いたフォルダ（一番上なら無し） */
  path?: string;
  commit?: string;
  filename?: string;
  installedAt: string;
}

export interface PluginInfo {
  id: string;
  name: string;
  version: string;
  description?: string;
  source: { kind: "dir" | "external"; path: string };
  origin?: PluginOrigin;
  status: PluginStatus;
  error?: string;
  capabilities: PluginCapability[];
  deniedCapabilities: PluginCapability[];
  allowedBots?: string[];
  /** tools:call で呼ぶ道具の決まり。道具の名前ごと。なければ承認が要る */
  toolPolicies?: Record<string, ToolPolicy>;
  toolJudge?: { modelId?: string; guide?: string };
  registered: {
    toolDrivers: string[];
    prompts: string[];
    hooks: string[];
    pushSenders: string[];
    http: boolean;
    httpPublic: boolean;
    websocket: boolean;
  };
  ui?: {
    pages: { id: string; label: string; icon?: string; kind?: "parts"; placement: "sidebar" }[];
    settingsTab?: { label: string; kind?: "parts" };
  };
  settings?: PluginSettingsView;
}

export function definePlugin(plugin: KarakuriPlugin): KarakuriPlugin {
  return plugin;
}

/**
 * HMAC-SHA256 署名をタイミング攻撃に強い方法で検証する。
 * signature は hex 文字列、または "sha256=<hex>" 形式を受け付ける。
 */
export function verifyHmacSha256(secret: string | Uint8Array, payload: string | Uint8Array, signature: string | undefined): boolean {
  if (!signature) return false;
  const raw = signature.trim();
  const hex = raw.toLowerCase().startsWith("sha256=") ? raw.slice(7).trim() : raw;
  if (!/^[0-9a-f]{64}$/i.test(hex)) return false;
  const expected = createHmac("sha256", secret).update(payload).digest();
  const actual = Buffer.from(hex, "hex");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
