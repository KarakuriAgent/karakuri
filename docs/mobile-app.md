# 設計：モバイルアプリ

状態：作っている途中。`packages/client` の切り出し、ログインの直し、`apps/mobile` の最初の画面、設定の各画面と Bot のパネル（11 章の 1〜3、6、7）まで。通知と共有メニューはまだ。2026-12-20

## 1. 目的と範囲

スマホで karakuri を、Web の画面ではなくアプリとして使えるようにする。アプリは Android の端末の上で動き、karakuri のサーバーには HTTP の API（と SSE・WebSocket）だけでつなぐ。Web の画面をブラウザや WebView で開いて使うものではない。

音声アシスタントのアプリ（[karakuri-voice-assistant](https://github.com/KarakuriAgent/karakuri-voice-assistant)）とは別のアプリで、統合しない。

最終的には、Web でできることをすべてアプリでもできるようにする。作る順番は 11 章。

| | 作る | 作らない |
|---|---|---|
| 端末 | Android | iPhone（後で足せるようにだけしておく。9 章） |
| 画面 | Web と同じものすべて：Bot の会話、チャット、承認と質問のカード、画像の添付、モデルと思考の深さの切り替え、設定の各画面、音声通話、プラグインの画面、MCP Apps | |
| 通知 | FCM で届け、押すと会話を開く。端末ごとにオン・オフできる | 通知の上での許可・拒否 |
| 端末の機能 | 共有メニューから karakuri に送る、ウィジェット、クイック設定のタイル | |
| ログイン | IdP のログインのページだけ Custom Tabs で開き、端末用のトークンを受け取る | アプリの中でのパスワード入力 |

## 2. 決めたこと

- **Expo（React Native）で作る。** WebView に Web を表示するのではなく、画面はネイティブの部品で作る。React の書き方と、画面に依存しないコードを Web と共有できる。iPhone 版も同じコードから作れる
- **Web は今の React のまま残す。** Web を Expo に寄せるかは、アプリの画面がそろってから、実物を比べて決める（8 章）
- **流用できるものは流用する。** 通信、イベントの受け方、会話の状態、画面に依存しない処理は `packages/client` に移し、Web とアプリの両方で使う。書き直すのは見た目だけにする
- **環境の違いはポートで閉じ込める。** サーバー側の `packages/core` と同じ考え方で、`packages/client` は「通信」「ログイン」「保存」「画面が見えているか」「通知の登録」などをポートとして受け取る。Web とアプリは、それぞれの実装を渡すだけにする（4 章）
- **サーバーの API はそのまま使う。** 足すのは、ログインの戻り先と確認の画面、FCM の通知の送り先だけ
- **ログインは Bearer の個人用 API トークンにする。** 仕組みはすでにある（`krk_...`）。端末ごとに 1 つ発行し、設定画面のトークンの一覧から消せる（6 章）
- **通知は FCM だけで送る。** iPhone 版を作るときも、FCM が APNs に中継できるので、送り先の種類は 1 つで済む（7 章）
- **通知の中身は Google に読ませない。** Web Push と同じ扱いにするため、端末ごとの鍵で暗号化して送り、アプリで復号して表示する（7 章）
- **画面はすべてアプリの中にネイティブで作る。** 外部のブラウザに飛ばす画面は作らない。例外は IdP のログインのページだけ（6 章）
- **WebView は、中身が HTML のものだけに使う。** プラグインの画面と MCP Apps は、プラグインや MCP サーバーが用意した HTML なので、アプリの中の WebView で表示する（5 章）
- **通知は端末ごとにオン・オフできる。** 既定はオフ。音声アシスタントのアプリで通知を受けているなら、こちらは要らないため（7 章）
- **システムプロンプトも道具も変えない。** モデルはアプリを知らない

## 3. 全体の構成

```text
packages/
  client/        Web とアプリで共有するクライアント（新規）
    src/         通信・イベント・状態・画面に依存しない処理。React にも依存しない
    src/react/   React のフックと状態（DOM に依存しない）。@karakuri/client/react
  push-fcm/      端末への通知（FCM）。PushSender の実装（新規）
apps/
  web/           今の Web。packages/client を使うように変える。見た目は変えない
  mobile/        アプリ（Expo + Expo Router）。packages/client と、自分の見た目とポートの実装
```

依存の向きは一方向にする。

```text
apps/web ─┐
          ├→ @karakuri/client/react → @karakuri/client → @karakuri/core/types
apps/mobile ┘
```

- `packages/client` が `@karakuri/core` から使うのは、型と、ブラウザでも動く `@karakuri/core/types` の値（`MAIN_GROUP_ID`・思考の深さの関数など）だけ。サーバー用のコードがアプリに入らないようにするため
- `packages/client` の中では `document`・`window`・`localStorage`・`navigator`・`location` に触らない。触る必要があるものは、すべてポートを通す
- `@karakuri/client` は React にも依存しない。React の部分は `@karakuri/client/react` に分ける

### 何をどこに移すか

| 今の場所（`apps/web/src`） | 移す先 | 変えること |
|---|---|---|
| `lib/api.ts` | `client/src/api.ts` | `fetch` と認証とログインへの移動を、ポートから受け取る（4 章） |
| `lib/api.ts` の `parseSSE`・`streamRequest` | `client/src/sse.ts` | そのまま |
| `lib/store.tsx` のイベントのつなぎ直し | `client/src/events.ts` | React から切り離し、つなぎ直しの決まりをクラスにまとめる |
| `lib/store.tsx` の承認・質問・Bot の状態の更新 | `client/src/state.ts` | 純粋関数（状態とイベントから、次の状態）にする |
| `lib/store.tsx` の残り | `client/src/react/AppProvider.tsx` | トーストの表示を外し、`toast` はポートで受け取る |
| `chat/useRunView.ts`・`chat/useChat.ts`・`bots/useBotChat.ts`・`chat/toolCalls.ts` | `client/src/react/` | 画面が見えているかの判定をポートに替える |
| `lib/attention.ts` | `client/src/attention.ts` | 「見えているか」「最後の操作」をポートから受け取る |
| `lib/modelOverride.ts`・`lib/thinking.ts`・`lib/schedule.ts`・`lib/policy.ts`・`lib/skill.ts` | `client/src/` | そのまま（画面に依存しない） |
| `lib/avatar.ts` の `accentOf` | `client/src/avatar.ts` | そのまま。画像から色を取る部分は、Web の実装に残す |
| `lib/router.ts` の `parseRoute` | `client/src/routes.ts` | URL の決まりだけを共有する。画面の切り替えはそれぞれで |
| `lib/push.ts` | Web に残す | 共有するのは、通知の登録のポートの形だけ |
| `lib/plugin-bridge.ts`・`components/PluginFrame.tsx` と MCP Apps のやりとり | `client/src/plugin-bridge.ts`（済み。MCP Apps は `@modelcontextprotocol/ext-apps` の AppBridge をそのまま使う） | 画面とのメッセージの決まりだけを移す。iframe と WebView の送り口・受け口は、それぞれに残す |
| `chat/useVoiceCall.ts` | `client/src/react/useVoiceCall.ts`（済み） | 音声の取り込みと再生、WebSocket の作り方をポート（`VoiceAudio`）に替える |

すべて移し済み。Web の側では、ポートの実装を `apps/web/src/platform/` に置き、`lib/api.ts` は `createApi` に Web の通信と認証を渡して `api` を作るだけになった。

## 4. ポート（差し替えポイント）

`packages/client` は、次のポートをまとめた `ClientPlatform` を受け取って動く。

```ts
// 今の ClientPlatform は、使う分だけ（PushRegistrar は refresh だけ、AudioPort と openSocket はまだない）。
// 下は、すべての段階を作り終えたときの形
interface ClientPlatform {
  http: HttpPort;
  auth: AuthPort;
  storage: KeyValueStore;
  /** ない環境は、毎回サーバーから読む */
  cache?: CachePort;
  presence: PresencePort;
  network: NetworkPort;
  push: PushRegistrar;
  audio: AudioPort;
  /** WebSocket を開く。アプリは Authorization を付ける */
  openSocket(path: string): Promise<WebSocket>;
  navigate(path: string): void;
  toast(text: string, kind?: "info" | "error" | "success"): void;
}

/** 通信。SSE のため、応答の本文を読みながら受け取れること */
interface HttpPort {
  baseUrl: string;              // Web は ""（同じ場所）。アプリはサーバーの URL
  fetch(url: string, init: RequestInit): Promise<Response>;
  /** Web は "same-origin"（Cookie）。アプリは "omit" */
  credentials: RequestCredentials;
}

interface AuthPort {
  /** 毎回付けるヘッダー。Web は空。アプリは Authorization: Bearer krk_... */
  headers(): Promise<Record<string, string>>;
  /** 401 のとき。Web はログイン画面へ移る。アプリはトークンを消してログイン画面を出す */
  unauthorized(): void;
}

/** 小さな値の保存。秘密の値は secure に置く */
interface KeyValueStore {
  get(key: string, o?: { secure?: boolean }): Promise<string | undefined>;
  set(key: string, value: string, o?: { secure?: boolean }): Promise<void>;
  delete(key: string, o?: { secure?: boolean }): Promise<void>;
}

/** 前に読んだ応答の写し。先にこれを出して、裏で読み直す（5 章「通信が遅いとき」） */
interface CachePort {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
}

/** 見ているか。通知を止める判断（docs/notifications.md の 5 章）に使う */
interface PresencePort {
  visible(): boolean;
  /** 最後に操作した時刻 */
  lastInputAt(): number;
  onVisibleChange(fn: (visible: boolean) => void): () => void;
}

interface NetworkPort {
  /** つながり直したとき。イベントのつなぎ直しを早める */
  onOnline(fn: () => void): () => void;
}

/** この端末で通知を受け取る */
interface PushRegistrar {
  support(): Promise<"ok" | "unsupported" | "denied" | (string & {})>;
  /** 押した操作の中で呼ぶ（許可を求めるため） */
  enable(): Promise<void>;
  disable(): Promise<void>;
  /** 開くたびに、登録が生きているか確かめて直す。伝える文があれば返す */
  refresh(): Promise<string | undefined>;
  /** 通知を押して開く会話 */
  onOpen(fn: (path: string) => void): () => void;
  /** 会話を開いたら、その会話の通知を消す */
  clear(path: string): Promise<void>;
}

/** 音声通話のマイクとスピーカー。形は WS /v1/voice に合わせる（docs/voice.md）。
 *  実際の名前は VoiceAudio（packages/client/src/react/useVoiceCall.ts）。再生は Web Audio と同じ形の AudioContext を返して共有のフックが並べる */
interface AudioPort {
  requestMic?(): Promise<void>;
  createContext(): Promise<VoiceAudioContext>;
  /** エコー除去つきで取り込み、届いた音（-1..1）とサンプルレートを渡す */
  openMic(ctx: VoiceAudioContext, onSamples: (floats: Float32Array, sampleRate: number) => void): Promise<VoiceMic>;
  openSocket(): VoiceSocket;
  /** 通話の間だけの端末の準備（音の経路など） */
  begin?(): Promise<(() => void) | void>;
}
```

| ポート | Web の実装 | アプリの実装 |
|---|---|---|
| `HttpPort` | ブラウザの `fetch` | `expo/fetch`（本文を読みながら受け取れる） |
| `AuthPort` | Cookie。401 で `/auth/login` へ | 端末用トークン。401 でログイン画面へ |
| `KeyValueStore` | `localStorage`（secure は使わない） | `expo-secure-store`（secure）と `AsyncStorage` |
| `CachePort` | なし（同じマシンから読むので待たない） | `expo-sqlite`（`apps/mobile/src/platform/cache.ts`） |
| `PresencePort` | `visibilitychange` と、入力のイベント | `AppState` と、画面に触れたとき |
| `NetworkPort` | `window` の `online` | `@react-native-community/netinfo` |
| `PushRegistrar` | 今の `lib/push.ts`（Web Push） | `expo-notifications` と FCM（7 章） |
| `AudioPort` | Web Audio（`apps/web/src/chat/useVoiceCall.ts`） | `react-native-audio-api`（`apps/mobile/src/platform/voice.ts`） |
| `openSocket` | ブラウザの `WebSocket`（Cookie） | `WebSocket` に `Authorization: Bearer` を付ける |
| `navigate` | 今の `lib/router.ts` | Expo Router の `router.push` |
| `toast` | 今のトースト | アプリのトースト |

- ポートの実装は、Web は `apps/web/src/platform/`、アプリは `apps/mobile/src/platform/` に置く。ほかの場所からブラウザや端末の機能に直接触らない
- テストでは、`packages/client` に偽のポートを渡す。サーバーのテストの `store-memory` と同じ役割

## 5. アプリの画面

### 画面の構成と URL

Expo Router を使い、**URL を Web と同じにする**。通知の `path` をそのまま開けて、後で Web に出力したときもリンクが変わらない。

| URL | 画面 | 段階（11 章） |
|---|---|---|
| `/login` | サーバーの URL の入力とログイン（アプリだけの画面） | 1 |
| `/` | メインの Bot の会話（なければ、メインの Bot の設定を促す） | 1 |
| `/b/<id>` | Bot の会話 | 1 |
| `/c/<id>`・`/new` | チャット | 1 |
| `/settings/general` | 一般（この端末の通知、ログアウト、トークン、タイムゾーンなど） | 1（端末の分）、2（残り） |
| `/settings/<tab>` | 提供元・モデル・道具・スキル・エージェント・予定・記憶・プラグイン・音声 | 2 |
| `/settings/plugin/<id>` | プラグインの設定タブ（WebView） | 3 |
| `/p/<plugin>/<page>` | プラグインの画面（WebView） | 3 |

- 一覧（グループ、Bot、チャットの履歴）は引き出しのメニューにする。Web の左メニューと同じ並び
- 幅の広い端末（タブレットや、後で Web に出したとき）では、一覧と会話を横に並べる。スマホの縦長の画面だけを前提にしない
- Bot のパネル（予定、中期記憶、裏の処理、購読）も、Web と同じく Bot の会話から開けるようにする（段階 2）

### 設定の画面

- Web の設定のタブを、すべてアプリの画面として作る。中身の読み書きは `api` をそのまま使う
- 入力の決まり（予定の入力欄の変換、道具の許可の条件の整理など）は、すでに `packages/client` に移した純粋関数を使い、Web と食い違わないようにする
- ファイルを選ぶもの（スキルのフォルダ、プラグインの ZIP、Bot のアイコン）は `expo-document-picker` と `expo-image-picker` を使う
- 長い文の編集（スキルの `SKILL.md` など）は、普通の複数行の入力欄で始める
- 見た目と動きは、Web をスマホで開いたときと同じにする。「会話に戻る」と横に流せるタブの列を上に置き、タブを替えても画面を積まずに中身だけを替える。`/settings` は「一般」を開く

### 会話の画面

- 中身は Web と同じフック（`useBotChat`・`useChat`）を使う。違うのは見た目だけ
- Markdown は React Native 用のライブラリで表示する（10 章で選ぶ）。Web の `react-markdown` と表示が大きくずれないよう、使う記法（表、コード、リンク）を Web に合わせる
- 道具のカード、承認と質問のカード、モデルと思考の深さの切り替えも、Web と同じ情報を出す。承認は、Web と同じく会話のカードで決める
- 画像の添付は `expo-image-picker` で選び、今の API と同じ形（`{ mimeType, data }`）で送る

### プラグインの画面と MCP Apps

プラグインの画面は、HTML と「部品」の 2 本立てにする。MCP Apps は MCP の標準で中身が HTML と決まっていて、外部の MCP サーバーは変えられないので、HTML だけ。

#### 部品で作る画面（新しく足す）

- プラグインが、画面の部品を JSON で返す。部品は karakuri が決めた範囲（文字、Markdown、一覧、カード、表、ボタン、入力欄、切り替え、画像など）に限る。入力欄は、今のプラグインの設定フォーム（`PluginSettingField`）の形を使う
- Web とアプリは、同じ JSON をそれぞれのネイティブの部品で描く。部品の型と、押したときの処理は `plugin-sdk` と `packages/client` で共有し、描く部分だけを別々に作る
- プラグインが React Native のコードを持ち込む方式は取らない。アプリの中でネイティブのコードを後から読み込めず、プラグインを入れるたびにアプリの作り直しになるため
- 向くもの：設定のフォーム、状態の一覧やダッシュボード、ボタンでの操作、定期的に変わる表示。向かないもの（HTML のまま）：VNC・地図・お絵描きのように自由に描くもの、ドラッグ操作の多い画面、1 秒に何度も変わる表示
- 部品の形式は、Slack の Block Kit に寄せて karakuri で小さく決めた（10 章。部品の一覧は `docs/plugins.md` の 9 章）
- 同じ部品を、プラグインの設定タブと、道具の結果のカード（見るだけ）にも使う

| | 足すもの |
|---|---|
| サーバー | `GET /v1/plugins/:id/ui/:page`（部品の JSON）、`POST` で同じ場所（操作を送り、新しい JSON を受け取る）、`/v1/events` に「画面が変わった」、マニフェストの `ui.pages` に種類（HTML か部品か）の印 |
| `plugin-sdk` | 部品の型と、ページを登録する口（表示するとき・押されたときの処理） |
| Web | 部品を描く部品。プラグインのページと設定タブで、HTML か部品かで出し分ける（今の iframe はそのまま） |
| アプリ | 部品を描く部品 |

- 既存のプラグインは直さなくてよい。HTML の画面はそのまま動き、アプリでは WebView で出す。部品に移すのは、アプリでもネイティブで出したいものだけ、移したくなったときに

#### HTML の画面と MCP Apps

- 中身が HTML なので、アプリの中の WebView（`react-native-webview`）で表示する。外部のブラウザには飛ばさない
- 今の仕組みでも、プラグインの HTML は直接サーバーを呼ばず、親の画面（ブリッジ）を通して自分の API と WebSocket を使っている。アプリでは、この親の役目をアプリが担い、API と WebSocket は Bearer で代わりに呼ぶ。プラグインの HTML は今のまま動く
- Web の `PluginFrame`・`plugin-bridge.ts` と MCP Apps のカードは、iframe と `postMessage` で画面とやりとりしている。アプリでは、同じ形のメッセージを WebView の `postMessage` と `onMessage` に通す。やりとりの形（ブリッジの決まり）は `packages/client` に移して共有し、Web の iframe とアプリの WebView は、送り口と受け口だけを差し替える
- WebView 自身にログインが要るのは、HTML・JS・CSS などのファイルの読み込みだけ。WebView の中の読み込みにはヘッダーを付けられないので、期限の短い使い捨ての URL（か Cookie）を発行する方法を、段階 3 で決める（10 章）
- WebView の中から、karakuri のサーバー以外のページへ移ろうとしたら止める

### 音声通話

- Web と同じ `WS /v1/voice` を使う。プロトコルは変えない（`docs/voice.md`）
- Bearer の端末用トークンで、WebSocket の接続に `Authorization` を付ける
- 音声の取り込みと再生（PCM）は端末の機能なので、ポート（`AudioPort`）にして、Web の Web Audio とアプリの実装を差し替える。会話の状態や字幕、承認の扱いは `useVoiceCall` の中身を `packages/client` に移して共有する
- Even G2 やイヤホンのボタンなど、音声アシスタントのアプリにある機能は持ち込まない

### 見た目の部品

- ボタン・入力欄・カード・トーストなどの部品は `apps/mobile/src/ui/` にまとめ、画面はそれを組み合わせて作る。後で Web に出すときや、見た目を変えるときに、直す場所を 1 か所にするため
- 色は Web と同じ考え方にする（Bot のアイコンの色を吹き出しに使う、ライトとダークの両方）

### アプリが裏にあるとき

- 全体のイベント（`/v1/events`）は、アプリが表にある間だけつなぐ。裏に回ったら切り、表に戻ったらつなぎ直して、最新の状態を読み直す（Web の「つなぎ直したら読み直す」と同じ決まり）
- 裏にある間の知らせは、通知だけで受け取る

### 通信が遅いとき

- 前に読んだ応答の写し（キャッシュ）を端末の SQLite（`cache.db`）に置き、開いたときは先にそれを出して、裏でサーバーから読み直す。届いたら差し替えて、写しも書き直す
- 置くもの：開いた直後に要る一式（自分・設定・プロバイダー・モデル・エージェント・グループ・道具・プラグイン・スキル・Bot・チャットの一覧・音声の状態）、チャットごとの履歴、Bot ごとの会話の最後のページ。履歴は新しい方から 100 件まで
- 置かないもの：承認・質問・Bot の受信箱。押せば動くので、古い値を出さない。秘密の値（API キー）は一覧の応答に入らないので、写しにも残らない
- 写しは実行していないときだけ書く。送信中の仮のメッセージは置かない。写しを出している間に送ったものは、サーバーの履歴が届いても消さない
- サーバーの URL ごとに分けて置く。全体で 32 MB を超えたら、古く使ったものから消す。形を変えたときはキーの版（`packages/client/src/cache.ts` の `VERSION`）を上げる
- `AppState.loaded` は写しを出せた時点で true、`fresh` はサーバーから読み終えたら true。「削除されたチャット・Bot」の判定は `fresh` で行う（写しの一覧には、新しく作ったものがまだないため）
- 開いたときに読めなかったら写しのまま使い、全体のイベントがつながった時点で全部読み直す
- 設定の「一般」の「キャッシュ」で、大きさを見て消せる。ログアウトや、トークンが使えなくなったときも消す

### 共有メニュー

- ほかのアプリの「共有」から、文字・URL・画像を karakuri に送れるようにする
- 送り先は、メインの Bot（既定）か、選んだ Bot。送る前に一言添えられる

### ウィジェットとクイック設定のタイル

- ホーム画面のウィジェット：メインの Bot に話しかける入口と、承認待ち・新着の有無を出す
- クイック設定のタイル：押すとメインの Bot の入力欄が開く
- ウィジェットは `react-native-android-widget` で、画面と同じ React で描く（`src/widget/`）。中身（メインの Bot の名前・作業中か・新着・決めることの件数・ほかの Bot の新着）は、アプリが開いている間に保存して描き直す。アプリが閉じているときは、Android が 30 分ごとに頼む描き直しのときだけ、保存したトークンでサーバーから読み直す（8 秒で諦めて、前の中身を出す）。つなぎ続けることはしない
- タイルは Expo に部品がないので、小さな `TileService`（Kotlin）を設定のプラグイン（`plugins/withQuickTile.js`）で足す。押すと `app.karakuri.mobile:///?compose=<時刻>` を開き、メインの Bot の入力欄にカーソルを置く。画面がロックされていれば、先に解除を求める

## 6. ログイン

音声アプリと同じ仕組み（`/auth/native/authorize` と `/auth/native/token`。RFC 8252 の PKCE）を使う。違うのは、ログインが済んだあとアプリに戻る先だけ。

```
アプリ                       Custom Tabs（IdP のページだけ）  サーバー
サーバーの URL を入力
verifier を作る ───────────→ /auth/native/authorize?code_challenge=…&redirect_uri=app.karakuri.mobile:/oauth&state=…&label=…
                             いつもの OIDC ログイン ─────────→ ログインを確かめる
                             「この端末を登録しますか」に「登録する」（POST）
                ←─────────── app.karakuri.mobile:/oauth?code=…&state=…
POST /auth/native/token { code, code_verifier } ──────────────→ code と verifier を確かめ、端末用トークンを発行
トークンを secure に保存     ←──────────────────────────────── { access_token, token_id }
```

- Custom Tabs を使うのは、IdP（Google など）のログインのページと、確認の画面だけ。多くの IdP は、アプリの中の WebView でのログインを禁止しているため。済んだらすぐアプリに戻る
- **戻り先はアプリ専用の URL（`app.karakuri.mobile:/oauth`）にする。** 音声アプリは端末の中で小さなサーバー（`http://127.0.0.1:<port>/callback`）を立てて受けているが、Expo では追加のネイティブのライブラリが要り、iPhone のログインの仕組み（ASWebAuthenticationSession）とも相性が悪い。RFC 8252 も、スマホのアプリにはアプリ専用の URL を勧めている。サーバーが認める戻り先は、ループバックと、この 1 つだけ（`NATIVE_APP_REDIRECT_URIS`）
- 発行するのは、今の個人用 API トークン（`krk_...`）と同じもの。ラベルは端末の名前（「Pixel 9」など）にする。設定画面のトークンの一覧に出て、そこから消せば、その端末はログアウトする
- **ログアウト**は、受け取った `token_id` で `DELETE /v1/tokens/:id` を呼び、自分のトークンを消す
- **`code` を横取りされても使えない。** 戻り先の URL は、ほかのアプリも名乗れる。`verifier` を知っているアプリだけがトークンに交換できる。`code` は 1 回限りで、2 分で期限が切れる
- **発行の前に、必ず確認の画面を出す（音声アプリも同じ）。** `GET /auth/native/authorize` は画面を出すだけで、`code` は「登録する」を押した `POST` でだけ発行する。悪意のあるアプリが自分の `challenge` で作ったリンクを踏ませても、確認なしにトークンを取られないようにするため。`POST` は Cookie のセッションと `Origin` の一致を求め、画面はほかのページに埋め込めないようにする。「やめる」では `error=access_denied` で戻す
- 開発中の確かめ用に、設定画面で発行したトークンを貼り付けてログインする入口も残す
- サーバーの URL は普通の保存先に、トークンは secure の保存先に置く

## 7. 通知

`docs/notifications.md` の 11 章の設計どおり、何をいつ送るかはそのままにして、届け方だけを足す。

| | そのまま使う | 足す |
|---|---|---|
| サーバー | `NotificationService`（条件、5 秒待ち、「見た」、文面）、端末の一覧、API | `PushDevice.target` の `kind: "fcm"`、`packages/push-fcm` の `PushSender` |
| アプリ | `path` で会話を開く | FCM の受信、復号、表示 |

```ts
// PushDevice.target に足す
{
  kind: "fcm";
  token: string;   // FCM の登録トークン
  installId: string; // アプリを入れるたびに作る ID。登録し直しても同じ端末として置き換える
  key: string;     // 端末が作った AES-256-GCM の鍵（base64）。Web Push の端末の鍵と同じく、端末の登録に入れて置く
}
```

### オン・オフ

- **既定はオフ。** ログインした直後には登録しない。音声アシスタントのアプリで通知を受けている人には、こちらは要らないため
- 設定の「一般」の「この端末の通知」で、オンにすると許可を求めて端末を登録し、オフにすると登録を消す（今の `PushRegistrar` の `enable`・`disable`）
- 最初にログインしたとき、通知をオンにするかを 1 度だけ尋ねる。断ってもあとで設定から変えられる
- 登録の一覧はサーバーにあるので、ほかの端末（Web の設定画面）からも消せる。消されていたら、アプリは次に開いたときにオフに戻し、その旨を伝える（Web と同じ）
- Bot ごとのオン・オフ（`notify`）は、今までどおり Bot の設定で選ぶ。端末のオン・オフとは別

### 中身の扱い

- **中身は暗号化して、データだけのメッセージで送る。** `PushMessage`（見出し、本文、`path`、`tag`）を、端末の鍵で AES-256-GCM で暗号化し、FCM の `data` に入れる。Google に伝わるのは、送った時刻と宛先の端末だけで、Web Push と同じになる
- アプリは受け取ったら復号し、`expo-notifications` で通知を出す。同じ `tag` の通知は置き換える
- 鍵は登録のたびにアプリで作り、TLS の上で登録の API に送る
- 送信の結果は、今の `PushSender` の結果の形（`ok`・`gone`・`retry`・`failed`）に合わせる。FCM が「登録が無効」と返したら `gone`
- FCM の鍵は、自分の Firebase プロジェクトのサービスアカウントをサーバーに置く（場所は環境変数で指定）。アプリのビルドには、同じプロジェクトの `google-services.json` を使う。利用者は本人だけなので、中継のサーバーは作らない
- 押したら `path` の会話を開く。会話を開いたら、その会話の通知を消す（Web と同じ）
- 同じ端末で Web 版の通知もオンにしていると 2 通届く。アプリで通知をオンにしたときに、Web 版をオフにするよう案内する
- 通知の上での許可・拒否はさせない（Web と同じ理由）

## 8. 後で Web を Expo に寄せられるようにするための決まり

いまは Web を置き換えないが、後で寄せる道を閉ざさないよう、アプリは次の決まりで作る。

- **URL を Web と同じにする。** Expo Router のファイルの置き方を、今の Web の URL（`/b/<id>`・`/c/<id>` など）に合わせる
- **端末でしか使えない機能は、ポートかファイルの分け方で閉じ込める。** 通知・共有メニュー・保存先などは `src/platform/` の実装か、`*.native.ts` と `*.web.ts` に分けたファイルに置く。画面のコードから `expo-notifications` などを直接呼ばない
- **スマホの縦長の画面だけを前提にしない。** 幅に応じて、一覧と会話を横に並べられる作りにする。キーボードでの操作（Enter で送るなど）も、Web で必要になる分は考えておく
- **ロジックは `packages/client` に置く。** アプリの中だけに、通信や状態の決まりを書かない。アプリで足したくなったら、まず `packages/client` に置けないか考える
- **ライブラリは、Web でも動くものを優先する。** 同じくらいの候補があれば、react-native-web で動く方を選ぶ
- **見た目の部品は `src/ui/` にまとめる。** 画面から直接、細かいスタイルを書き散らさない

寄せるかどうかは、アプリの画面がそろった時点で、Expo の Web 出力と今の Web を、次の点で比べて決める。

- 文字の選択とコピー、Markdown の表示、PC の広い画面での見やすさ
- 最初の表示の速さ
- Web だけの機能（設定の画面、プラグインの画面、MCP Apps、音声通話、Web Push）の移しやすさ

## 9. iPhone 版を作るとき

- 画面とロジックはそのまま使う
- 通知は FCM のまま、Firebase に APNs の鍵を登録する。Apple Developer Program の登録が要る
- iPhone では、データだけの通知は確実には届かない。暗号化した中身は、通知を表示する前に書き換える仕組み（Notification Service Extension）で復号する
- ログインの戻り先は、同じ `karakuri://auth` を使う

## 10. 試して確かめること

作り始める前、または最初に確かめる。結果はこの章に書き足す。

### 分かったこと（2026-12-20）

- **pnpm のワークスペースのまま動く。** Expo SDK 58 で、`packages/client` と `@karakuri/core/types` をソースのまま読み、Android 向けにまとめられた。ただし React の版が Web（19.3.1）とアプリ（19.3.0。React Native が決める）で違うため、`apps/mobile/metro.config.js` で `react`・`react-dom`・`react-native` をアプリの分だけに固定している。固定しないと、`packages/client` が Web 用の React を引き、フックが壊れる
- **Markdown は、`marked` で分解して自分で描く。** 余分なネイティブの部品が要らず、表・コード・リンク・取り消し線を Web と同じに出せる。`javascript:` などのリンクは開かない
- **ブラウザでのログインから戻る URL を、Expo Router も画面の行き先として扱う。** Android では `app.karakuri.mobile:/oauth?code=...` がアプリに届くと、`expo-web-browser` とは別に Expo Router も `/oauth` を開こうとし、「Unmatched Route」が出る。`app/+native-intent.tsx` でこの URL だけ画面を動かさないようにした
- **実機で、ログインと会話の送受信は動いた**（`expo/fetch`）。返事が少しずつ表示されるかは、まだよく見ていない
- **設定と Bot のパネルは、Web の部品を同じ名前で移した。** `apps/mobile/src/ui/kit.tsx` が Web の `components/ui.tsx` と同じ名前の部品（Button、Input、Select、Card、Modal など）を持ち、`src/settings/`・`src/bots/` は Web と同じファイル名・同じ props にした。見た目は Web をスマホで開いたときと同じにした（Tailwind の値をそのまま移す）。画面の切り替えはアニメーションなしで、引き出しのメニューは Web と同じく会話の画面を横へずらして出す
- **ファイルの取り込みは `expo-document-picker`、声の試し聞きは `expo-audio`、日時は `@react-native-community/datetimepicker`。** Android ではフォルダを選べないので、スキルは選んだファイルをフォルダの直下に置く。中にフォルダがあるスキルは Web で足す
- **プラグインの画面は、サーバーの入れ物の画面（`/plugin-ui-host`）を WebView で開く。** アプリは Bearer で `POST /v1/plugins/:id/ui-ticket` から 1 回・1 分だけの券をもらい、`/plugin-ui-host?ticket=…` を開く。サーバーは券と引き換えに、そのプラグインの `/plugin-ui/<id>/` だけに効く Cookie（12 時間）を渡し、中に Web と同じ sandbox の iframe でプラグインの画面を開く。iframe とアプリの間の postMessage は入れ物の画面が中継し（ArrayBuffer は base64 にする）、API と WebSocket はアプリが Bearer で代わりに呼ぶ。決まりの中身（`createPluginBridge`）は `packages/client` に移し、Web の iframe と共有した
- **MCP Apps は、画面の HTML を Bearer で読み、WebView の中の `srcdoc` の sandbox の iframe で動かす。** CSP は中身の先頭に meta で入れる。会話の入力欄に足す・次の発言に添える（`ui/message`・`ui/update-model-context`）も Web と同じ
- **共有メニューは `expo-share-intent` で受け取る。** 文字・URL・画像（複数可）を受け、`/share` の画面で送り先の Bot と一言を選んで送る。画像は長い辺を 1600px までに縮める（`expo-image-manipulator`。Bot のアイコンも同じ部品で 256px にする）
- **通知は `expo-notifications` で受け取る。** FCM のデータだけのメッセージは、アプリが閉じていても `expo-task-manager` の裏の処理で受け取れる。そのため裏の処理は、画面より前（`apps/mobile/index.ts`）で登録する。開くのは `@noble/ciphers`（JS だけの AES-GCM）。同じ `tag` は通知の ID にして置き換える
- **Firebase の設定（`google-services.json`）は、リポジトリに入れない。** CI では Secrets の `GOOGLE_SERVICES_JSON` から作り、なければ通知なしで作る。サーバーは `KARAKURI_FCM_SERVICE_ACCOUNT` があるときだけ FCM で送り、`GET /v1/push` の `kinds` に `fcm` を入れる。アプリはそれを見て、オンにできるかを決める
- **日時は、端末の日付と時刻を選ぶ部品で入れる**（予定・中期記憶の期限。`src/ui/DateTimeField.tsx`）
- **音声通話は `react-native-audio-api` で作った。** Web Audio と同じ形（AudioContext・AudioBuffer）なので、再生の順番の決め方や字幕・承認の扱いは `packages/client` の `useVoiceCall` を Web と共有し、端末ごとに違うのはマイク・再生・WebSocket のつなぎ方（`VoiceAudio`）だけにした。マイクは `AudioRecorder` の `voiceCommunication`（エコー除去つき）で 24 kHz・モノラルを受け、音の経路は通話用（`inCommunication`）でスピーカーから出す。WebSocket には React Native の 3 つ目の引数で `Authorization` を付ける。通話はアプリ全体で 1 つ持つので、画面を移っても切れない。通話の間は「通話中」の通知を出し、マイクのフォアグラウンドサービスにする（`RecordingNotificationManager`）。画面を消しても、ほかのアプリに移っても続き、通知から終了と消音ができる
- **アプリと Web のアイコンは、「からくり」のエージェントのアイコンから作った。** `python3 scripts/make-icons.py <画像>` で、白い背景を抜いて、Web（favicon・ホーム画面）とアプリ（ランチャーのアダプティブアイコン・テーマのアイコン・通知）の分を書き出す。Bot のアイコンを替えたら、作り直す
- **MCP のログインは、ブラウザのログイン用の画面（`openAuthSessionAsync`）で開く。** アプリは `POST /v1/tool-providers/:id/login` に `{ "returnTo": "app" }` を付け、サーバーはその state のときだけ、結果を Web の画面ではなく `app.karakuri.mobile:/tools-login?login=…` に返す。戻り先は決まった 1 つだけで、任意の URL には返さない
- **部品で作る画面は、Slack の Block Kit に寄せた karakuri の小さな形にした。** 型つきの部品（文字、Markdown、画像、カード、一覧、表、数値、ボタン、フォーム、切り替え、区切り）の平らな並びで、ボタンは `action` の名前だけを持ち、押すとプラグインが新しい画面を返す。Adaptive Cards（テンプレートと式）と A2UI（エージェントが画面を流し込む）は、要るものより大きいので使わなかった。どの部品も `kit.tsx` の部品と `Markdown` で描け、足したライブラリはない。同じ部品で、プラグインの設定タブ（`kind: "parts"`）と、道具の結果のカード（`ToolResult.ui`。見るだけ）も描く（`docs/plugins.md` の 9 章）

### まだ確かめていないこと

どれも実機で試す。

- `expo/fetch` で SSE（`/v1/events` と実行ごとのイベント）を、届いた順に少しずつ受け取れるか。開発用のビルドとリリースビルドの両方で
- アプリが閉じているときに FCM のメッセージを受け、開いて通知を出せるか
- プラグインの画面で、WebView の中の sandbox の iframe に Cookie（`krk_pui`）が付くか
- 音声通話で、エコー除去と途切れない再生が十分か（`react-native-audio-api`）。だめなら自作モジュール（Kotlin）にする。画面を消しても通話が続くか
- ウィジェットの描き直しと、タイルから開いたときに入力欄にカーソルが入るか

## 11. 作る順番

全部作る。段階ごとに、使える状態にしてから次へ進む。

### 準備

1. **`packages/client` を切り出す。** 3 章の表のとおりに移し、Web をそれを使うように変える。Web の動きは変えない。偽のポートでテストを書く
2. **サーバーのログインを直す。** 音声アプリと同じ `/auth/native/*` に、アプリ専用の戻り先と、発行前の確認の画面を足す。テストを書く

### 段階 1：毎日使える最小限

3. **`apps/mobile` を作る。** Expo Router、ログイン、メインの Bot の会話、引き出しのメニュー、Bot とチャットの会話、承認と質問のカード、画像の添付、モデルと思考の深さの切り替え（最初の形は済み。実機での確かめ待ち）
4. **通知を足す。** `packages/push-fcm`、`kind: "fcm"`、アプリの受信と表示、設定の「この端末の通知」のオン・オフ（最初の形は済み。実機での確かめ待ち）
5. **共有メニューを足す**（最初の形は済み。実機での確かめ待ち）

### 段階 2：設定と Bot のパネル

6. **設定の各画面。** 一般、提供元、モデル、エージェント、道具（許可の条件、MCP の接続と OAuth のログインを含む）、スキル、予定、記憶（中期・長期）、プラグイン（入れる・設定・ログ）、音声（最初の形は済み。実機での確かめ待ち）
7. **Bot のパネル。** 予定、中期記憶、裏の処理、購読（最初の形は済み。実機での確かめ待ち）

### 段階 3：プラグインの画面と音声

8. **プラグインの画面と MCP Apps。** WebView と、iframe と共通のブリッジ。プラグインの設定タブも（最初の形は済み。実機での確かめ待ち）
9. **部品で作る画面。** 形式を決め、サーバー・`plugin-sdk`・Web・アプリに足す（最初の形は済み。実機での確かめ待ち）
10. **音声通話。** `AudioPort` と、`useVoiceCall` の共有（最初の形は済み。実機での確かめ待ち）

### 段階 4：端末の機能

11. **ウィジェットとクイック設定のタイル**（最初の形は済み。実機での確かめ待ち）

### 後で

- iPhone 版（9 章）
- Expo の Web 出力と今の Web の比較（8 章）
