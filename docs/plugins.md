# 設計：外部プラグイン機構

状態：実装済み（Phase 1〜5 のうち、実プラグインでの実機通し確認を除いて実装。自動テスト・型チェック・Web ビルドで確認。実機確認は #8 で行う）。2026-12-17。対象は [#37](https://github.com/KarakuriAgent/karakuri/issues/37)。土台は [docs/architecture.md](architecture.md)、[docs/tools.md](tools.md)、[docs/tool-approval.md](tool-approval.md)、[docs/mcp.md](mcp.md)

## 1. 目的と範囲

Home Assistant 連携（[#8](https://github.com/KarakuriAgent/karakuri/issues/8)）や Google カレンダー・Gmail（[#9](https://github.com/KarakuriAgent/karakuri/issues/9)）のような外部サービス連携から、通知先・外部窓口・独自データ・独自 API・独自 Web 画面まで、karakuri 本体に直書きせずに外部プラグインとして追加・改造できるようにする。

| 領域 | プラグインができること | 章 |
|---|---|---|
| 道具・プロンプト・フック | `ToolDriver`（道具・設定フォーム・秘密・OAuth・危険判定 `assess`・購読 `watch`・スキル同梱）、`PromptContributor`、`HookProvider` の登録 | 5 |
| 通知・外部窓口 | `PushSender` の追加、外部イベントからの Bot 起動、外部チャット窓口からの送受信、サーバーイベントの購読 | 6 |
| データの保存 | プラグイン専用の KVS（SQLite）、専用フォルダ、暗号化された秘密の保管 | 7 |
| HTTP API | 認証付き API（`/v1/plugins/:id/api/*`）と、公開 Webhook 受け口（`/webhooks/plugins/:id/*`） | 8 |
| Web 画面 | サイドバーの専用ページ、設定画面のタブ（会話内の画面枠は既存の `ToolResult.app` をそのまま使う） | 9 |
| 確認の画面 | 導入済みプラグインの一覧・状態・権限・エラー・ログの表示 | 10 |

今回は作らない：公開カタログ（マーケットプレイス）、Web / API からの任意のローカル絶対パス指定（Web / API で扱えるのは `~/.karakuri/plugins/<id>/` への ZIP 展開・Git クローンのみ）、別プロセス／別言語ランタイム（別言語の道具は既存の `mcp-command` を使う）。

## 2. 決めたこと

- **使うのは本人だけという前提で作る。** karakuri にログインできるのは持ち主ひとりなので、ログインした人が Web からプラグイン（＝任意のコード）を入れられることは許す。守るのは、本人以外から入ってくるもの（外部チャットの相手、公開 Webhook、プラグイン UI に出る外のデータ）と、事故（壊れたプラグインが本体を巻き込むこと）
- **インプロセスの ESM 動的 `import` で動かす。** karakuri サーバーは Node.js 24 以上（`tsx`）で動いている。同じプロセスで読み込めば、既存の `ToolDriver`（`assess`・`login`・`watch`・`tasks`・`apps`・`binding`）や Hono のルートを独自プロトコルに翻訳せずそのまま使える
- **Web / API からは `~/.karakuri/plugins/<id>/` への ZIP アップロード・Git クローンのみ導入でき、即座に反映される。** 任意のローカル絶対パスを Web / API から指定させることはしない。手元の別フォルダを直接参照する開発モードは `~/.karakuri/plugins.json` だけで行う。ZIP は Zip Slip・シンボリックリンク・サイズ上限（20 MB / 展開後 50 MB）を検査し、Git は `https://`・`ssh://`・`git@...` のみ許可（`file://`・フック実行を禁止）。リポジトリの中のフォルダを指定すると、その中身だけを入れる（アプリとプラグインを同じリポジトリに置く形のため）。フォルダは `..`・絶対パス・`.git` を拒否し、途中のシンボリックリンクと、フォルダの外を指すシンボリックリンクも拒否する。`package.json` に `dependencies` がある場合は `--ignore-scripts` 付きで自動インストールする（ローカルパス依存は拒否）。プラグインのフォルダと設定ファイルはすべて `protectedPaths` に加え、Bot のコマンド実行から読み書きさせない
- **使う機能はマニフェストで宣言する（`capabilities`）。** 宣言していない口は登録できない。インプロセスなので完全な OS 隔離ではないが、「どのプラグインが公開 Webhook や外部チャットに触れるか」を画面で一目で確かめられ、意図しない権限の混入を防ぐ
- **名前空間で衝突を防ぐ。** 道具の種類・フック ID・HTTP パス・KVS・秘密の鍵・データフォルダはすべて `<pluginId>` で区切る。他プラグインのデータや秘密、本体の API パスには触れない
- **1 つのプラグインの失敗で、本体全体を止めない。** 読み込みや `setup`・`start` で失敗したプラグインは「失敗」として記録してスキップし、本体とほかのプラグインはそのまま動かす。途中の登録は破棄する
- **Web 画面は `apps/web` の再ビルドなしで載せる。** プラグインが持つ静的な HTML/JS/CSS を、MCP Apps（[docs/mcp.md の 11 章](mcp.md#11-画面mcp-apps)）と同じく `sandbox="allow-scripts allow-forms"`（`allow-same-origin` なし）の iframe で出し、`postMessage` のブリッジ経由で自分の API だけを呼べるようにする
- **SDK パッケージ `@karakuri/plugin-sdk` を切り出す。** プラグインが `@karakuri/core` の内部ファイルに依存しないよう、公開する型とヘルパーを 1 か所にまとめる。SDK は npm に出さず、karakuri が `~/.karakuri/plugins/node_modules/@karakuri/plugin-sdk` に本体の SDK を指す中継を置く。導入したプラグインはそれを読むので、`KarakuriError` などが本体と同じクラスになる
- **読み込み直すときは、プラグインのフォルダを複製してから読む。** ESM は同じ URL のファイルを 1 度しか読まないため、同じ場所から読み直しても入口以外のファイルは古いままになる。導入・更新・有効化のたびに `~/.karakuri/plugins/.runtime/<id>-<n>/` に複製して読み、止めたら消す
- **会話の先頭側と承認の守りを崩さない。** プラグインの道具もすべて `ToolRunner` と `ToolGate` を通る。`HookProvider` は禁止を緩められない。外部イベントはユーザーの発言として扱わない

## 3. 置き場所・マニフェスト・設定

### 置き場所

次の 2 通りの読み込みに対応する（`KARAKURI_DATA_DIR` を変えていれば、その中）。

1. **フォルダ配置**：`~/.karakuri/plugins/<id>/karakuri-plugin.json`
2. **外部パスの参照**：`~/.karakuri/plugins.json` にローカルのディレクトリパスを書く（別リポジトリで開発中のプラグインをそのまま読み込む用途）

```json
{
  "plugins": {
    "homeassistant": {
      "enabled": true,
      "path": "/Users/me/workspace/karakuri-plugin-homeassistant"
    },
    "kanban": {
      "enabled": false
    }
  }
}
```

- `plugins.json` がなくても、`~/.karakuri/plugins/*` はすべて有効として読み込む。`plugins.json` に `enabled: false` があれば読み込まない
- `plugins.json` に書いた外部パスも、他のユーザーが書き換えられる権限なら警告または拒否し、起動時にすべて `protectedPaths` に足す（Bot のコマンド実行が開発リポジトリのソースを書き換えて次の起動で任意コードを実行するのを防ぐ）
- `plugins.json` 自体のパーミッションが他ユーザーから読める／書ける場合は、`mcp.json` と同じく `chmod 600` を促して読み込まない
- フォルダ配置と `plugins.json` の両方に同じ `id` がある場合は、`plugins.json` の設定（`enabled`・`path`・`denyCapabilities`・`allowedBots`）を優先する
- `allowedBots` は、`bots:channel` で外部チャットのメッセージを送り込め、`bots:read` で会話を読め、`bots:post` で発言を足せる Bot の ID の一覧。書いていなければ、どの Bot にも使えない。設定の「プラグイン」タブで、いずれかの権限を持つプラグインに Bot を選べる
- 画面から ZIP・Git で入れたものは `~/.karakuri/plugins/<id>/` に置き、由来（ZIP のファイル名、Git の URL・ブランチ・フォルダ・コミット）を `.karakuri-origin.json` に書く。Git から入れたものは画面から最新に更新できる
- `~/.karakuri/plugins` の中で、`.` で始まるもの（`.staging-*`・`.backup-*`・`.runtime`）と `node_modules`（SDK の中継）は karakuri が使う。プラグインとしては読まない
- 外部パス参照のプラグインは、自分で SDK を解決できるようにしておく（例：開発中のリポジトリで karakuri の `packages/plugin-sdk` を `pnpm link` する）。画面から有効・無効を切り替えたあとは、複製を `~/.karakuri/plugins/.runtime` に置いて読むので、中継の SDK も使える

### マニフェスト（`karakuri-plugin.json`）

```json
{
  "id": "homeassistant",
  "name": "Home Assistant",
  "version": "0.1.0",
  "apiVersion": 1,
  "description": "Home Assistant の機器確認と操作",
  "entry": "./dist/index.js",
  "capabilities": ["tools", "storage", "http", "ui"],
  "ui": {
    "pages": [
      {
        "id": "dashboard",
        "label": "ホーム",
        "icon": "home",
        "entry": "./ui/dashboard/index.html",
        "placement": "sidebar"
      },
      {
        "id": "status",
        "label": "状態",
        "kind": "parts",
        "placement": "sidebar"
      }
    ],
    "settingsTab": {
      "label": "Home Assistant",
      "entry": "./ui/settings/index.html"
    },
    "connectDomains": []
  }
}
```

| 項目 | 制約 |
|---|---|
| `id` | `^[a-z0-9][a-z0-9-]{0,23}$`。予約語（`core`・`system`・`karakuri`・`basic`・`schedule`・`web`・`image`・`command`・`mcp`・`mcp-http`・`mcp-command`）は不可 |
| `apiVersion` | 整数。現在は `1` のみ。合わなければ読み込まずエラーにする |
| `entry` | プラグインフォルダ内の相対パスのみ（`..` やフォルダ外へのシンボリックリンクは不可）。ESM の `.js` / `.mjs`（開発時は `.ts` も可）。`.js` / `.ts` のときは、プラグインフォルダの `package.json` に `"type": "module"` が必要（CommonJS として読まれると、SDK と本体が別の実体になるため） |
| `capabilities` | 使う権限の配列（下の表）。空でもよい |
| `ui` | `capabilities` に `"ui"` があるときだけ有効。`entry` はフォルダ内の相対パスのみ |
| `ui.pages[].kind` | `"html"`（既定。`entry` の HTML を出す）か `"parts"`（部品で作る画面。`entry` は書かない。9 章） |
| `ui.settingsTab.kind` | ページと同じ。`"parts"` のときはページ ID `settings` で中身を返す。そのときは `ui.pages` に ID `settings` を使えない |

### 権限（`capabilities`）一覧

| 権限 | できること | 注意度 |
|---|---|---|
| `tools` | `ToolDriver` の登録 | 通常 |
| `prompts` | `PromptContributor` の登録 | 通常 |
| `hooks` | `HookProvider` の登録 | 通常 |
| `push` | `PushSender` の登録 | 通常 |
| `storage` | 専用 KVS と専用データフォルダの読み書き | 通常 |
| `secrets` | 専用スコープの秘密の読み書き | 通常 |
| `events:read` | `EventHub` のイベント購読 | 通常 |
| `bots:event` | 外部イベントとして Bot を動かす | 要確認 |
| `bots:channel` | 外部チャット窓口として Bot とやりとりする | 強 |
| `bots:read` | `allowedBots` で許可した Bot の会話を読む | 強 |
| `bots:post` | `allowedBots` で許可した Bot の発言を、会話に足す | 強 |
| `models` | 登録したモデルを、会話とは別に 1 回だけ使う | 通常 |
| `tools:call` | karakuri に登録した道具を呼ぶ。道具ごとの権限と承認に従う（6 章） | 強 |
| `http` | 認証付き API（`/v1/plugins/:id/api/*`）と WebSocket 中継（`/v1/plugins/:id/ws/*`）の追加 | 通常 |
| `http:public` | 認証なし API（`/webhooks/plugins/:id/*`）の追加 | 強 |
| `ui` | 独自 Web 画面（サイドバーページ・設定タブ）の追加 | 通常 |

ユーザーは `plugins.json` の `denyCapabilities?: string[]` で、プラグインが宣言した権限の一部を止めることもできる（例：公開 Webhook だけ止めて使う）。

## 4. SDK とライフサイクル

### パッケージ構成

プラグインの `package.json` では、`@karakuri/plugin-sdk` を `devDependencies` に入れる。`dependencies` に書いてあっても、導入時に外してから依存を入れる（npm にはないため）。

- `packages/plugin-sdk`（`@karakuri/plugin-sdk`）：プラグイン開発者が import する唯一のパッケージ。型定義（`KarakuriPlugin`・`PluginContext`・`PluginRuntime`・`ToolDriver` 等の公開ポート型）とヘルパー（`definePlugin`・`wrapExternalText`・`verifyHmacSha256`・`KarakuriError`）だけを持つ
- `packages/plugins`（`@karakuri/plugins`）：マニフェスト検証、ローダー、`PluginManager`、スコープ付きの保存・秘密・Bot・イベントのファサード実装。依存の向きは `server → plugins → core`（`core` は `plugins` に依存しない）

### エントリーポイントの形

```ts
import { definePlugin } from "@karakuri/plugin-sdk";

export default definePlugin({
  async setup(ctx) {
    // 道具・フック・HTTP ルート・通知先などを登録する（まだ DB 以外のサービスは動いていない）
  },
  async start(rt) {
    // 全サービスが立ち上がった後に呼ばれる（WebSocket 接続やポーリング開始など）
  },
  async stop() {
    // サーバー終了時の後片付け
  },
});
```

### 起動と終了の順番

1. **探索・検証**：`~/.karakuri/plugins` と `plugins.json` を読み、マニフェスト・パーミッション・パス・`id` の重複を確かめる。この時点で、読み込む予定のプラグインフォルダと `plugin-data` を `protectedPaths` に加える
2. **読み込みと `setup`**：有効なプラグインを `id` の昇順で `import()` し、タイムアウト付き（15 秒）で `setup(ctx)` を呼ぶ。例外や権限違反があれば、そのプラグインの登録をすべて破棄して `status: "failed"` にし、次へ進む
3. **コンテナの組み立て**：収集した `toolDrivers`・`promptContributors`・`hookProviders`・`pushSenders` を `createContainer()` に渡す
4. **本体サービスの起動**：`seeder` → `tools.registerSystem` → `approvals.recover` → `notifications.start` → `bots.start` → `subscriptions` / `schedules` / `remoteTasks`
5. **プラグインの `start`**：`setup` に成功したプラグインの `start(rt)` を順に呼ぶ（各 15 秒）。失敗したら `status: "degraded"` としてエラーを記録し、本体は止めない
6. **HTTP の待ち受け開始**：プラグインの HTTP ルートと UI 配信をマウントして起動
7. **終了（SIGINT / SIGTERM）**：`PluginManager.stopAll()` で全プラグインの `stop()` を並行実行（全体 3 秒上限）し、続いて `tools.closeAll()` を呼んで終了する。1 つの `stop()` が同期で例外を投げても、ほかの片付けは続ける

### 動かしたままの導入・更新・切り替え

画面や API から導入・更新・有効化・無効化・権限変更をしたときは、再起動せずに反映する。

1. **取得と検証**：ZIP の展開または Git のクローンを `~/.karakuri/plugins/.staging-*` に行い、マニフェストの検証と依存のインストールまで済ませる。ここで失敗したら何も変えない
2. **前の版を止める**：`stop()`、イベント購読の解除、道具の種類の登録解除（その種類の提供元のつなぎも閉じる）
3. **置き換え**：前の版を `.backup-*` に退避し、新しい版を `~/.karakuri/plugins/<id>/` に置く
4. **読み込み**：フォルダを `.runtime/<id>-<n>/` に複製して `import()` し、`setup` → 道具の登録 → `start`
5. **戻す**：新しい版の読み込みや `setup` が失敗したら、退避した前の版に戻して読み込み直し、「前の版に戻しました」というエラーを返す。成功したら退避したものを消す

設定の `onChange` は `start` の前と設定の保存時に 1 回ずつ呼び、15 秒で打ち切る。

## 5. 道具・プロンプト・フック

### 道具（`ctx.registerToolDriver(driver)`、`tools`）

- 既存の `ToolDriver`（[docs/tools.md](tools.md)・[docs/mcp.md の 12 章](mcp.md#12-core-と-api-の変更)）をそのまま登録できる。設定フォーム（`fields`）、秘密の暗号化保管（`SecretStore`）、OAuth ログイン（`login`）、引数検査と禁止（`assess`）、リソース変更の見張り（`watch`）、長い処理（`tasks`）、会話内画面（`apps`）、スキル同梱（`skills`）、ログ（`logs`）がすべてそのまま動く
- `driver.kind` は `<pluginId>` または `<pluginId>:<name>` のみ許可する（例：`homeassistant`、`google:calendar`）。組み込みや他プラグインと衝突しない
- `driver.system = true` はプラグインからは禁止する（削除できない組み込み道具専用）
- 道具には `ctx.origin` で今の実行のきっかけが渡る（`user`・`schedule`・`plugin`・`event`・`channel`・`bot`。分からなければ `undefined`）。本人の発言から始まり、ほかの Bot に頼んだ先も `user`。ユーザーが始めた実行でだけ許したい操作（後で Bot を起こす登録など）は、`user` でなければ断る
- 結果に `ui`（部品で作る画面と同じ形の `{ title?, blocks }`）を付けると、Web とアプリの道具のカードに部品で出す（9 章）
- **OAuth コールバックの汎用化**：現在 `apps/server/src/app.ts` の `/oauth/callback` が `@karakuri/tools-mcp` の `LoginFailure` 型を直接 import している箇所を `@karakuri/core` に移す。これにより、`ToolDriver.login` を実装したプラグイン（#9 Google など）も同じ `/oauth/callback` をそのまま使える

### プロンプト（`ctx.registerPromptContributor(contributor)`、`prompts`）

- `id` は自動的に `<pluginId>:<id>` になる。渡したオブジェクトは複製せずに包むので、クラスで書いてもよい
- 実行時に例外を投げても Bot の実行は止めず、ログに記録してその分だけ省く
- **キャッシュの注意**：返す文章が毎回変わると、そこから後ろのプロンプトキャッシュが無効になる。日時や毎回変わる一覧を入れないことを SDK のドキュメントに明記する

### フック（`ctx.registerHookProvider(provider)`、`hooks`）

- `id` は自動的に `<pluginId>:<id>` になる
- `beforeToolCall` は追加のブロックのみでき、`ToolGate` が決めた禁止や承認を緩めることはできない
- `beforeToolCall` で例外が出たら安全側（その呼び出しをブロック）にする。`afterToolCall` の例外はログに残し、元の結果をそのまま返す

## 6. 通知・外部イベント・外部チャット窓口

プラグインには `Stores` や `BotService` の生インスタンスを渡さず、権限ごとに絞ったファサードだけを渡す。

### 通知の届け先（`ctx.registerPushSender(sender)`、`push`）

- 現在 `PushDevice["target"]["kind"]` が `"web"` 固定の型になっている部分を拡張し、プラグインの `kind`（`<pluginId>` または `<pluginId>:<name>`）を受け入れられるようにする
- `PushSender` に任意の `parseTarget?(raw: unknown): Record<string, unknown>` を足し、端末登録（`POST /v1/notifications/devices`）の入力検証を各 sender に委ねる

### 外部イベントから Bot を動かす（`rt.bots.deliverEvent(...)`、`bots:event`）

Webhook（#11）や外部サービスの常駐接続（Home Assistant の状態変化など）から、Bot を起動するための口。

```ts
interface PluginEventInput {
  botId: string;
  /** 画面や履歴に出す送信元の名前（例: "Home Assistant"） */
  sourceName: string;
  /** ユーザーが設定した指示や用途（あれば） */
  instruction?: string;
  /** 外部から届いた本文。自動で外部文章の囲みに入れる */
  payload: string;
  /** 同じ出来事の二重処理を防ぐキー。省略可。24 時間保持 */
  dedupeKey?: string;
}
```

- **ユーザーの発言として扱わない。** `MessageAuthor` の `event` に `pluginId` を足す。`message-format.ts`・`memory-rules.ts`・`approval-judge.ts`・`Messages.tsx` では既存の `event` と同じく、外からの知らせとして扱う（[docs/mcp.md の 10 章](mcp.md#bot-に届ける) と共通）
- **`instruction` はユーザーの指示として扱わない。** プラグインが渡すものなので、ユーザーが書いたとは確かめられない。`instructionBy: "plugin"` を付け、承認の判断では `plugin (<id>)` からの指示として見せる
- **本文は自動で外部文章の囲み（`wrapExternalText`）に入れる。** プラグインが囲み忘れても、`ApprovalJudge` やモデルがユーザーの指示と誤認しない
- **重複排除**：`dedupeKey` が指定されていれば、`(pluginId, botId, dedupeKey)` を DB（`plugin_dedupe`）に記録し、24 時間以内の再送は `{ accepted: false, reason: "duplicate" }` で静かに弾く（#11 の要件と土台を共有）。Bot に届けられなかったとき（Bot がないなど）は記録を取り消し、同じキーで送り直せるようにする
- **レート制限**：1 プラグイン × 1 Bot あたり 1 時間に 20 回まで。超えたら `{ accepted: false, reason: "rate_limited" }` を返す（暴走防止）

### 外部チャット窓口（`rt.bots.sendChannelMessage(...)`、`bots:channel`）

Telegram・Discord など（#35）の外部メッセージング基盤と Bot をつなぐための口。

```ts
interface ChannelMessageInput {
  botId: string;
  channelId: string;            // 外部側の部屋・スレッド識別子
  senderId: string;             // 外部側の送信者 ID
  senderName?: string;
  text: string;
  images?: { mimeType: string; data: string }[];
  dedupeKey?: string;
}
```

- `MessageAuthor` に `{ type: "channel", pluginId, channelId, senderId, senderName?, name }` を足し、会話の画面にも「どの窓口の誰から来たか」が分かるように出す
- **送ってくるのは本人とは限らない。** 中期記憶の整理では、ユーザーの発言ではなく外からの文章として扱う（記憶の根拠にしない）。外部チャットから始まった実行は、予定や外からの知らせと同じく「ユーザーが関わっていない」実行として扱い、予定の追加や時刻の変更はできない
- どの Bot で外部チャットを受け付けるかは、`plugins.json`（または設定画面）の `allowedBots` で許可した Bot に限る（未設定の Bot には送れない）
- **承認は外部チャットの文章からはできない。** 既存の原則どおり、承認待ちの判断は karakuri の画面／承認 API からのみ行う
- 返答を外部チャットへ返すときは、プラグインが下の `rt.events.subscribe` で `run.completed` / `run.failed` / `approval.requested` を受け取って送信する

### Bot 一覧とサーバーイベント購読（`rt.bots.list()` / `rt.events.subscribe(...)`）

- `rt.bots.list()`：`bots:event`・`bots:channel`・`bots:read`・`bots:post`・`events:read` のいずれかがあれば呼べる。返すのは `id`・`name`・`groupId`・`allowed`（使ってよい Bot に選ばれているか）の要約だけ（システムプロンプトやモデル設定・秘密は返さない）
- `rt.events.subscribe(fn)`（`events:read`）：`EventHub` のイベントを非同期に受け取る。コールバックの例外はログに記録して握りつぶし、本体や他の購読者を止めない
- `rt.events.seen(id)`（`events:read`）：実行（`runId`）・承認・質問の ID を、ユーザーが画面で見ていたか（[notifications.md](notifications.md#見ているかの判断)）。自分で知らせを送るプラグインが、見ている人に送らないために使う。覚えているのは 1 分だけで、画面から届くまで間があるので、5 秒ほど待ってから聞く

### Bot の会話を読む（`rt.bots.history(botId, query?)`、`bots:read`）

会話を振り返って、後で要ることを拾うプラグイン（[docs/proactive.md](proactive.md)）のための口。

```ts
interface PluginHistoryQuery { limit?: number; before?: string }   // limit は 1〜100、既定 20
interface PluginMessage {
  id: string;
  author:
    | { type: "user" } | { type: "assistant" }
    | { type: "bot"; id: string; name: string; reply: boolean }
    | { type: "event"; name: string; pluginId?: string; scheduleId?: string; external: boolean }
    | { type: "channel"; name: string; senderName?: string; external: true };
  text: string;          // 本文の文字だけ
  at: string;            // 受け取った日時
  hasImages?: boolean;   // 画像の中身は渡さない
  tools?: string[];      // 道具を使った返信なら、その名前
}
// 戻り値は { messages: PluginMessage[]（古い順）, hasMore }。続きは messages[0].id を before に渡す
```

- `allowedBots` で許可した Bot だけ。ほかは `invalid` を投げる
- 思考・道具の呼び出しの引数と結果・通話の記録は返さない。返すのは、人が画面で読む本文に近いものだけ
- `external` は本人以外が書いた文（外のサーバー・プラグインの知らせ、外部チャット）。ユーザーの指示や事実の根拠にしないこと
- 話題ごとのチャットは読めない

### Bot の発言を足す（`rt.bots.post(input)`、`bots:post`）

外のアシスタントを Bot として見せるプラグインが、相手から自発的に届いた文を、その Bot の発言として出すための口。

```ts
rt.bots.post({ botId, sourceName, text, dedupeKey?, card?, notice?, now? }): Promise<{ accepted: true; messageId } | { accepted: false; reason: "duplicate" | "not_allowed" | "rate_limited" }>
```

- **モデルは動かさない。** Bot に考えさせて伝えさせるときは `deliverEvent` を使う
- 画面では Bot の発言として出し、新着の印と通知も普段の返信と同じ。モデルには、Bot 自身の発言ではなく外から届いた文（`from="event"` と外部文章の囲み）として渡し、記憶の根拠にもしない
- Bot が実行中なら、終わるのを待ってから足す（道具の呼び出しと結果の間に入れないため）。`now: true` を付けると待たずに出す。外の確認の答えを実行が待っているときなど、待つと出せないものに使う。新着の印と通知は付くが、モデルと記憶には渡さない。`notice` は、もともとモデルに渡さないので、いつも待たずに出す
- `text` は 32,000 字まで。1 プラグイン × 1 Bot あたり 1 時間に 60 回まで
- `card` を付けると、発言の下に部品のカードを出す（9 章の「会話のカード」）
- `notice: true` を付けると、発言ではなく**システムのお知らせ**として、会話に薄く小さな文字で出す。新着の印も通知も付けず、モデルと記憶にも渡さない。知っておけば足りる出来事に使う。見た目を変えたいときは `card` を付けると、`text` の代わりにその部品を出す（登録した部品も使える。外枠は付かないので、要るなら部品 `card` で囲む。`waiting` は使えない）。回数は発言とは別に 1 時間 60 回まで

足した発言は、後から直せる。どれも、そのプラグインが足した、今の会話の発言だけが対象。

```ts
rt.bots.update({ botId, messageId, text?, card?, notice? }): Promise<boolean>   // card: null でカードを外す。notice: true でお知らせに変える。並びは変わらない
rt.bots.remove(botId, messageId): Promise<boolean>
rt.bots.posted(botId, before?): Promise<{ messages: { id; text; at; card? }[]; next? }>   // 新しい順
```

会話の発言には、リアクションを付けられる。ユーザーの発言や Bot の返信も対象。

```ts
rt.bots.react(botId, messageId, reactions: string[]): Promise<boolean>   // この絵文字の並びに入れ替える。空なら外す。絵文字でないものは捨てる
```

- `bots:post` が要り、`allowedBots` で許可した Bot の今の会話だけ。発言の文字は変えられない。新着の印も通知も付けず、モデルには渡さない

### モデルを 1 回使う（`rt.models.list()` / `rt.models.generate(input)`、`models`）

```ts
rt.models.list(): Promise<{ id; name; providerId; contextWindow; maxTokens; input }[]>
rt.models.generate({ modelId, system?, text, maxTokens?, signal? }): Promise<{ text: string; truncated: boolean }>
```

- karakuri に登録したモデルを、会話とは別に 1 回だけ使う（長期記憶の整理と同じ `modelCaller`）。道具は渡さず、思考はオフ
- どのモデルを使うかは、プラグインの設定でユーザーに選ばせる。クラウドのモデルを選べば料金がかかる
- 同じプラグインの呼び出しは 1 つずつ順に動く。`maxTokens` は既定 2,000、最大 32,000（モデルの上限で切る）。10 分で止め、プラグインを止めると待っている分も止める
- 長すぎて入らないときは `invalid`（`details.reason` が `too_long`）、モデルがなければ `invalid`（`no_model`）
- 手元のモデルは、Bot の返信と取り合う。プラグインは、使われていないときに呼ぶこと

### 登録した道具を呼ぶ（`rt.tools`、`tools:call`）

自分で道具を選んで動く外のアシスタントを、モデルとしてつなぐプラグインのための口。相手が道具を呼ぶとき、どの Bot の会話からかは分からないことがある。そこで Bot の道具の設定は使わず、**プラグインに許した権限**で動かす。

```ts
rt.tools.list(): Promise<{ name; label?; provider; description; inputSchema; unavailable?: string }[]>
rt.tools.call({ tool, args, approvalBotId?, waitMs? }): Promise<
  | { status: "done"; content; isError? }
  | { status: "pending"; callId; reason: "approval" | "running" }
  | { status: "refused"; reason }>
rt.tools.result(callId, { waitMs? }): Promise<同じ形>
```

| 決めること | 決める側 | 場所 |
|---|---|---|
| どの道具を相手に見せるか | プラグイン | プラグインの画面 |
| 道具ごとの権限、自動判定のモデルと目安 | ユーザー | 設定の「プラグイン」。プラグインの画面にも埋め込める（`toolAccess`） |
| 承認カードをどの Bot に出すか | プラグイン | `approvalBotId` |
| 承認するかどうか | ユーザー | 承認カード |

- **権限はプラグインに持たせない。** プラグインが自分で「許可」に変えられてしまうため。プラグインの画面に出したいときは、本体が描く部品 `toolAccess` を置く（11 章）。決まりは [docs/tool-approval.md の 12 章](tool-approval.md#12-プラグインからの呼び出し)
- **`approvalBotId` は出し先だけを決める。** その Bot に選んである道具・権限・設定は使わない。`allowedBots` にない Bot か、指定なしで承認が要るときは、実行せずに `refused` を返す。黙って別の Bot に出さない
- **承認を待つ間、プラグインを待たせない。** `pending` と `callId` をすぐ返す。承認が要らないものは、終わるまで `waitMs`（既定 20 秒、最大 2 分）だけ待つ。許可されたらその場で実行し、結果は `result` で取りに来てもらう。`callId` は、呼んだプラグインだけが使える
- 待っているものと結果はメモリにだけ持つ。再起動したら承認待ちは取り消し、前の `callId` は `not_found` になる（実行中だったものは、終わっていることもある）。自動でやり直さない。終わった結果は 24 時間で消す。終わっていないものは 1 プラグインにつき 20 件まで
- 呼ばれるたびに提供元と権限を読み直す。`list` の後で外した道具や禁止した道具は動かない
- 結果の切り詰めと制限時間は、Bot が呼んだときと同じ
- 次の道具は対象外にする（`unavailable` に理由を入れる）
  - Bot ごとの設定や秘密が要るもの（`ToolDriver.binding`。コマンド実行など）
  - Bot の会話が前提のもの（選択肢つきの質問、予定、会話の検索、長期記憶、画像の生成など。`ToolDriver.needsAgent`）

#### 道具を Bot ごとに選ばないプロバイダー

`ProviderConfig` の `toolsBy?: <pluginId>` で決める。画面で選べるのは、`tools:call` を持つプラグインだけ。単位をモデルにしないのは、別のモデルでも中身が同じアシスタントなら、どちらから呼ばれたか分からないため。

- そのプロバイダーのモデルで動くときは、Bot に選んだ道具をモデルに渡さない。選択は消さずに残し、ほかのモデルに戻したらまた使える
- Bot の編集画面では、道具とスキルの欄の代わりに、どのプラグインで決めるかを案内する。Web とモバイルの両方
- プラグインを外したら、印だけが残る。画面には名前の代わりに ID を出し、道具は渡さないままにする

## 7. データの保存と秘密の保管

他プラグインや本体のデータと完全に分離した保存先を提供する。

### KVS（`ctx.storage.kv`、`storage`）

SQLite に `plugin_kv(plugin_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (plugin_id, key))` を足す。

```ts
interface PluginKv {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;     // 1 値あたり 1 MB まで
  delete(key: string): Promise<boolean>;
  list(prefix?: string): Promise<{ key: string; value: unknown; updatedAt: string }[]>;
}
```

- 必ず `WHERE plugin_id = ?` が固定で付くため、他プラグインの値は読めない・書けない
- プラグインの総キー数・サイズが大きくなりすぎないよう、1 値 1 MB の上限を付ける

### 専用データフォルダ（`ctx.storage.dir`、`storage`）

- `~/.karakuri/plugin-data/<pluginId>/` を自動で用意し（パーミッション `0700`）、その絶対パスと安全なパス解決ヘルパー `resolvePath(rel)`（フォルダ外へ抜ける `..` を拒否）を渡す
- `protectedPaths` に `~/.karakuri/plugin-data` をまるごと含め、Bot のコマンド実行から読み書きさせない
- ファイルキャッシュやプラグイン独自の SQLite ファイルなどを置きたい場合に使う

### 画面から送られたファイル（`ctx.uploads`）

- 自分の画面が `bridge.uploads.upload(file)` で送ったファイルを、`ctx.uploads.get(id)` で受け取る。`{id, name, mimeType, size, path}` を返し、持ち主が違う・まだそろっていない・期限が切れたものは `undefined`
- `path` は本体の置き場所（`~/.karakuri/uploads/`）なので書き換えない。残したいものは自分のフォルダへ写し、`ctx.uploads.remove(id)` で消す。使われないまま 24 時間たつと本体が消す
- 権限は要らない。読めるのは自分の画面から送られたものだけ（[設計](uploads.md)）

### 暗号化された秘密（`ctx.secrets`、`secrets`）

- 既存の `SecretStore`（AES-256-GCM 暗号化）を、プレフィックス `plugin:<pluginId>:` で包んで渡す（`get`・`set`・`delete`・`has`）
- 本体の `provider:*`・`tool:*`・他プラグインの `plugin:<other>:*` には一切触れられない
- 道具（`ToolDriver`）の提供元ごとの秘密は、これまでどおり `ToolProviderRuntime.secret()`（`tool:<providerId>:<name>`）を使う。`ctx.secrets` は道具の提供元に紐づかないプラグイン全体の秘密（Webhook の署名鍵、チャットボットのトークンなど）に使う

## 8. プラグイン独自の HTTP API

`ctx.registerRoutes(build)` で Hono ルーター（または `PluginRouter` ラッパー）を登録する。本体のルート（`/v1/bots`・`/auth`・`/oauth`、管理用の `/v1/plugins/:id/settings` など）を上書き・横取りできないよう、マウント先は名前空間で固定する。ルーターから見たパスは `/` 始まりになる。

| 種類 | 必要な権限 | マウント先 | 認証・守り |
|---|---|---|---|
| 認証付き API | `http` | `/v1/plugins/:pluginId/api/*` | `d.auth.apiMiddleware()` が必ず先に通る（OIDC セッション Cookie / Bearer JWT + CSRF Origin 確認）。`c.get("user")` でログインユーザーを参照可。セッションの `Cookie` と `Authorization` はプラグインに渡さない |
| 公開 API（Webhook 等） | `http:public` | `/webhooks/plugins/:pluginId/*` | ログインなし。ボディ上限（既定 1 MB、最大 10 MB）は読みながら確かめ、超えた時点で打ち切る。`Cache-Control: no-store` を強制。`Cookie` は渡さない（外のサービスの `Authorization` は渡す）。署名検証等はプラグイン側で行う（SDK に `verifyHmacSha256` 等を用意） |

- エラーハンドリングは本体と統一し、`KarakuriError` と `ZodError` は本体と同じ JSON 形式・ステータスコードで返す。未捕捉の例外は詳細を外部に漏らさず `500` を返し、プラグインのログに記録する
- `http:public` を持つプラグインは、設定画面に「外部からログインなしでアクセスできる URL があります」と明示する

### WebSocket 中継（`ctx.registerWebSocketProxy(resolve)`、`http`）

LAN 内の機器の VNC など、ブラウザから直接つなげない WebSocket を、karakuri のログイン越しに画面へ届けるための口。プラグインは接続先を決めるだけで、本体がログインを確かめてからバイト列をそのまま流す。

```ts
ctx.registerWebSocketProxy(async (req) => {
  // req: { path: "/vnc", search: "", protocols: ["binary"], user }
  if (req.path !== "/vnc") return undefined; // 404
  return { url: "ws://192.168.1.20:6080/websockify", headers: { Authorization: `Bearer ${await ctx.secrets.get("password")}` } };
});
```

- 受け口は `/v1/plugins/:pluginId/ws/*`。ログインは音声の WebSocket と同じ（Bearer JWT か、セッション Cookie と公開 URL に一致する `Origin`）
- ブラウザの `Cookie` と `Authorization` は中継先に渡さない。`Sec-WebSocket-Protocol` と `Sec-WebSocket-Extensions` はそのまま渡し、中継先が選んだ値をブラウザへ返す
- 中継先は `ws://` か `wss://` のみ。URL に認証情報は書けない（`headers` で渡す）。`Host`・`Connection`・`Upgrade`・`Sec-WebSocket-*` などは本体が持ち、プラグインからは指定できない
- `undefined` を返すと 404、`KarakuriError` を投げるとその状態で断る。接続先は 10 秒以内に返す
- 1 プラグインあたり同時 16 本まで。プラグインを止める・入れ替えると、開いている接続も数秒以内に切る

## 9. プラグイン独自の Web 画面

`apps/web` を再ビルドせずにプラグインが独自画面を出せるよう、MCP Apps（[docs/mcp.md の 11 章](mcp.md#11-画面mcp-apps)）と同じ「隔離 iframe ＋ `postMessage` ブリッジ」方式にする。

### 置き場所と表示位置

プラグインはビルド済みの静的ファイル（HTML・JS・CSS。React / Svelte / 素の HTML など何でもよい）をプラグインフォルダ内に置き、マニフェストの `ui` で宣言する（`capabilities` に `"ui"` が必要）。

| 場所 | URL（karakuri 画面側） | 出る場所 | 用途の例 |
|---|---|---|---|
| `ui.pages[]`（`placement: "sidebar"`） | `/p/:pluginId/:pageId` | サイドバーの「拡張」セクション（グループとチャットの間。1 件以上あるときだけ表示） | カンバン、Home Assistant ダッシュボード |
| `ui.settingsTab` | `/settings/plugin/:pluginId` | 設定画面の左メニュー（下部に区切って表示） | プラグイン固有の詳細設定・Webhook URL 表示 |
| 会話内のカード枠（既存） | `/v1/apps/:id/frame` | 会話の道具カードの中 | 道具の実行結果に添える小さな画面（既存の `ToolResult.app` を利用） |

### 配信と隔離

- 静的ファイルは `GET /plugin-ui/:pluginId/*` から配信する（`auth.pageMiddleware()` でログイン必須。`..` やフォルダ外へのリンクは 404）
- レスポンスに次のヘッダを必ず付ける：
  - `Content-Security-Policy`: `default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src <許可済みドメインまたは 'none'>; frame-ancestors 'self'; sandbox allow-scripts allow-forms`
  - `Cache-Control: no-store`（HTML）
- karakuri 画面は `<iframe sandbox="allow-scripts allow-forms" src="/plugin-ui/:pluginId/...">` で開く
- **`allow-same-origin` を付けない。** これにより、iframe 内のスクリプトは karakuri のセッション Cookie に触れず、`/v1/*` を直接 `fetch` することもできない（karakuri 本体の CSP `frame-src 'self'` もそのまま効く）

### 親画面とのブリッジ（`@karakuri/plugin-sdk/ui`）

`allow-same-origin` がなくても自分のバックエンド API と連携できるよう、親（Web は `PluginFrame.tsx`、アプリは WebView。決まりの中身は `packages/client/src/plugin-bridge.ts`）と子（iframe）の間で `postMessage` の小さなプロトコルを用意する。

| メソッド | できること | 制限 |
|---|---|---|
| `api.request({ method, path, body, headers })` | **そのプラグイン自身の `/v1/plugins/:pluginId/api/*` だけ** を親が代理で呼び、結果（status・body）を返す | `path` は `/` 始まり。URL として組み立てて正規化した後（`%2e%2e` や `\` も `..` になる）に、自分の `/api` の中に収まるかを確かめる。`%2f`・`%5c` も拒否。他プラグインや本体の `/v1/*`（管理 API を含む）は呼べない |
| `host.getContext()` | 現在のテーマ（`light` / `dark`）・プラグイン ID・表示位置を返す | 読み取りのみ |
| `host.listBots()` | Bot の `id`・`name`・`groupId` の一覧を返す | 読み取りのみ（設定画面で紐づけ先の Bot を選ぶ用途） |
| `host.navigate(path)` | karakuri 内の画面へ移る（例：`/b/:id`、`/settings/tools`） | 許可した内部パスのみ。外部 URL は不可 |
| `host.notify(message, kind?)` | karakuri 画面のトーストを出す | 文字列のみ |
| `ws.open({ socketId, path, protocols? })` | **そのプラグイン自身の `/v1/plugins/:pluginId/ws/*` だけ** に親が WebSocket を開き、届いた中身を子へ渡す | `path` の確かめ方は `api.request` と同じ。`socketId` は子が決める（英数字・`_`・`-` で 64 文字まで）。1 画面あたり同時 8 本まで。iframe を読み込み直すと閉じる |
| `ws.send({ socketId, data })` | 開いた WebSocket に文字列か `ArrayBuffer` を送る | つながった後のみ |
| `ws.close({ socketId, code?, reason? })` | 閉じる | `code` は 1000 か 3000〜4999 |
| `uploads.begin({ name, size, mimeType, data })`・`uploads.append({ id, offset, data })` | ファイルを本体の受け取り口（[設計](uploads.md)）へ送る。`data` は `ArrayBuffer` | 1 回 4 MB まで。持ち主は、親がいつもそのプラグインにする |

親から子へは、テーマが切り替わったときの `theme.changed` 通知も送る。WebSocket では、`ws.open`（`protocolName`）・`ws.message`（`data`。文字列か `ArrayBuffer`）・`ws.close`（`code`・`reason`・`wasClean`）・`ws.error` を `socketId` 付きで送る。`@karakuri/plugin-sdk/ui` の `bridge.ws.connect(path, protocols?)` は、これを WebSocket と同じ形（`readyState`・`onmessage`・`send`・`close` など）にまとめたもので、noVNC の `RFB` にもそのまま渡せる。`bridge.uploads.upload(file, { onProgress? })` は、ファイルを 4 MB ずつに分けて `uploads.begin`・`uploads.append` で送り、`{id, name, mimeType, size}` を返す。プラグインは `@karakuri/plugin-sdk/ui` の小さなクライアント関数（依存ゼロ）を使うか、素の `window.parent.postMessage` でも話せる。

### 部品で作る画面（`kind: "parts"`）

HTML を書かずに、画面の部品を JSON で返す。Web とアプリは、それぞれ自分の部品で描く（iframe も WebView も使わない）。アプリでもネイティブの見た目で出したい画面に向く。VNC・地図・お絵描きのように自由に描くもの、1 秒に何度も変わる表示は、今までどおり HTML にする。

形は Slack の Block Kit に寄せた、型つきの部品の平らな並び。ボタンなどは `action` の名前だけを持ち、押されるとプラグインが新しい画面を返す。Adaptive Cards（テンプレートと式を持つ）や A2UI（エージェントが画面を流し込む）は、ここで要るものより大きいので使わない。

マニフェストの `ui.pages[]` に `kind: "parts"` のページを書き、`setup` で中身を返す口を登録する（`ui` 権限が要る）。

```ts
ctx.registerPage("status", {
  async render() {
    return {
      title: "状態",
      refreshSeconds: 30,
      blocks: [
        { type: "stats", items: [{ label: "温度", value: "22℃" }] },
        { type: "buttons", buttons: [{ label: "消す", action: "off", style: "danger", confirm: "消しますか？" }] },
      ],
    };
  },
  async action(req) {
    if (req.action === "off") await turnOff();
    // 何も返さなければ render() を呼び直す。{ ...page, toast: { text, kind } } でトーストも出せる
  },
});

// 裏で状態が変わったら、開いている画面に読み直させる（rt.pageChanged も同じ）
ctx.pageChanged("status");
```

| 部品 | 形 |
|---|---|
| `text` | `{ text, style?: "title" \| "body" \| "muted" }` |
| `markdown` | `{ text }`（会話と同じ描き方） |
| `image` | `{ url, alt? }`。`https:` か `data:image/...` だけ出す |
| `file` | `{ name, mimeType?, data }`。保存ボタン（会話のカードだけ）。`data` は base64 で、大きさの上限はない（会話と一緒に DB に入るので、その分だけ増える）。本体が会話のファイルとして保存し、カードには `id` と `size` が残る |
| `card` | `{ title?, blocks }`。入れ子は 3 段まで |
| `list` | `{ items: [{ title, subtitle?, badge?: { text, tone? }, action? }] }`。`action` があると押せる |
| `table` | `{ columns, rows }`（文字列の 2 次元配列） |
| `stats` | `{ items: [{ label, value }] }` |
| `buttons` | `{ buttons: [{ label, action, style?: "primary" \| "secondary" \| "danger", confirm? }] }` |
| `form` | `{ id, fields, values?, submit: { label, action } }`。`fields` は設定フォームと同じ `PluginSettingField`。送ると `{ action, values }` が届く。`secret` の値は画面に返さない |
| `toggle` | `{ label, value, action }`。切り替えると `{ action, value }` が届く |
| `toolAccess` | `{ tools?: string[] }`。プラグインの画面だけ（会話のカードでは捨てる）。任せるプロバイダー・使ってよい Bot・道具ごとの権限・自動判定を、**本体が描いて保存する**。決めた値はプラグインに渡さず、プラグインからは変えられない。`tools` は権限を出す道具の名前で、なければ全部。`tools:call` がなければ何も出ない |
| `divider` | `{}` |

- 画面は `{ title?, blocks, refreshSeconds? }`。`refreshSeconds`（5 以上）を付けると、見えている間だけその間隔で読み直す
- 操作は `{ action, values?, value? }`。答えは新しい画面で、`toast` を添えられる
- 本体は返った JSON をそろえてから画面に渡す。知らない部品や形の違う部品は捨てる。部品は入れ子も含めて 200 個、文字列は 10,000 文字、表の行と一覧の項目は 500 まで。`render` / `action` は 15 秒で打ち切る
- プラグインが投げたエラーは、ふつうのエラーの答えになる（`KarakuriError` はその種類のまま、ほかは 502）
- 型（`UiPage`・`UiBlock`・`UiActionRequest`・`UiActionResult`）は `@karakuri/plugin-sdk` から使える。描く側の共通の処理は `packages/client` の `usePartsPage` と `parts.ts`
- 設定タブも部品で作れる。`ui.settingsTab` に `kind: "parts"` を書き（`entry` は書かない）、`ctx.registerPage("settings", ...)`（SDK の `SETTINGS_PAGE_ID`）で中身を返す。API も `/v1/plugins/:id/ui/settings` で同じ

#### 道具の結果に添える部品

道具の結果（`ToolResult`）に `ui: { title?, blocks }` を付けると、Web とアプリの道具のカードの下に部品で出す。プラグインの道具に限らず、どの道具でも使える。

```ts
execute: async () => ({
  content: [{ type: "text", text: "室温は 22℃ です" }],
  ui: { blocks: [{ type: "stats", items: [{ label: "室温", value: "22℃" }] }] },
}),
```

- モデルが読むのは `content` の文字だけ。`ui` は渡さず、「画面の部品でもユーザーに見えている」という一文だけを結果の後ろに足す（MCP Apps の画面と同じ）
- 本体（`ToolRunner`）が画面と同じ決まりでそろえ、結果のメッセージ（`toolResult` の `ui`）に残す。`refreshSeconds` と `toast` は捨てる。そろえた後の JSON が 20 万文字を超えるもの、部品が 1 つも残らないもの、エラーの結果のものは残さない
- カードの中では見るだけ。ボタンとフォームは出さず、一覧の項目は押せず、切り替えは今の状態を出すだけ。操作が要るなら、部品で作るページに分ける

#### 会話のカード

`rt.bots.post` に `card: { title?, blocks, waiting? }` を付けると、Bot の発言の下に部品で出す（`bots:post` と `ui`）。何が届いたらどのカードにするかはプラグインが決め、本体は渡された部品を描くだけ。

```ts
ctx.registerCardHandler(async ({ botId, messageId, action, values }) => {
  await answer(action);
  await rt.bots.update({ botId, messageId, card: { blocks: [{ type: "text", text: "許可しました" }] } });
  return { toast: { text: "送りました" } };
});

await rt.bots.post({
  botId, sourceName: "外", text: "どちらにしますか？ A / B",
  card: { waiting: true, blocks: [{ type: "choices", options: ["A", "B"] }] },
});
```

- モデル・通知・検索が使うのは `text` だけ。カードがなくても分かる文にする
- ボタンの `action` はプラグインの `registerCardHandler` に届き、モデルは動かない
- 部品 `choices` は、1 つ選んでもらう質問の選択肢（カードだけで使える。1 つ 200 文字まで）。押すと、**見えている文字を、ユーザーの発言として送る**（本人が書いて送ったのと同じ）。プラグインが別の文に変えることはできない
- 選択肢を押すと、本体が**押したものだけ**を閉じ、選んだものに印を付ける（`{ options, answer?, closed: true }`）。ほかにも答えを待つ選択肢があるときは、どれへの答えか分かるように、発言の前に質問を引用する（`> 質問`、空行、選んだ文字。質問は 200 文字まで）。入力欄に自由に書いたときは、待っている選択肢をすべて閉じる（`answer` は、同じ文字の選択肢があるときだけ）。karakuri の外で答えたときは、プラグインが `update` でこの形にする
- `waiting: true` の間は枠の色を変え、Bot の一覧に返事待ちの印を出す。選択肢を閉じたら自動で外れる。ほかは `update` で外す
- 押せるのは、今のカードにある操作だけ。古い画面から押すと 409
- カードの操作は、本体の道具の承認とは別のもの。承認の決まりには影響しない
- 画面と同じ決まりでそろえる。`refreshSeconds` は使えない。そろえた後の JSON は 250 万文字まで（`data:` の画像 1 枚が入る大きさ）

#### 部品を登録する・ほかのプラグインの部品を使う

本体の部品を組み合わせたものに名前を付けて登録し、カードと、部品で作る画面で使える。

```ts
ctx.registerPart("preview", (data) => [{ type: "image", url: thumb(data) }], { shared: true });
// 使う側。自分の部品なら name は "preview" だけでよい
{ type: "part", name: "pdf/preview", data: { fileId }, fallback: "資料.pdf" }
```

- サーバーで本体の部品に直してから画面に渡す。部品が増えても、Web とアプリは直さない
- ほかのプラグインから使えるのは `shared: true` のものだけ。`data` は、部品を登録したプラグインに渡る
- 相手が入っていない・止まっている・失敗した・入れ子が深すぎるときは、`fallback` の文字を出す
- 部品の中のボタンを押した操作は、**部品を使った側**に届く。カードは作ったときの形で残るので、ページめくりのように状態を持つものは、登録した側の画面（`ui.pages`）に作る

## 10. 画面と API

### HTTP API

| メソッド | パス | 内容 |
|---|---|---|
| GET | `/v1/plugins` | 導入済みプラグインの一覧（ID・名前・版・状態・読み込み元・由来・権限・登録したもの・UI 定義・エラー） |
| POST | `/v1/plugins` | プラグインの導入（`multipart/form-data` の `file` で ZIP アップロード、または JSON の `{ gitUrl, ref?, path?, replace? }` で Git クローン。`path` はリポジトリの中のフォルダ）。`~/.karakuri/plugins/<id>/` に配置して即反映 |
| PUT | `/v1/plugins/:id` | 有効/無効（`enabled`）・権限制限（`denyCapabilities`）・許可 Bot（`allowedBots`）の変更と即反映 |
| PUT | `/v1/plugins/:id/settings` | プラグイン自身の設定値・暗号化秘密の保存と、関連する道具一覧の自動更新（`registerSettings` で宣言した項目） |
| POST | `/v1/plugins/:id/update` | Git から導入したプラグインを、導入したときのフォルダから最新に更新して即反映 |
| DELETE | `/v1/plugins/:id` | プラグインの停止・削除（`~/.karakuri/plugins/<id>/` の実体ごと削除。外部パス参照は設定のみ解除）。プラグインの KVS・`ctx.secrets`・設定・`plugin-data/<id>` も消す。道具の提供元の設定は残す |
| GET | `/v1/plugins/:id/logs` | そのプラグインの直近ログ（メモリ保持、新しい 200 行まで） |
| ALL | `/v1/plugins/:id/api/*` | プラグイン独自の認証付き API（`http`） |
| GET（Upgrade） | `/v1/plugins/:id/ws/*` | プラグインの WebSocket 中継（`http`） |
| ALL | `/webhooks/plugins/:id/*` | プラグイン独自の公開 API（`http:public`） |
| GET | `/plugin-ui/:id/*` | プラグイン UI の静的ファイル配信（ログイン必須、`ui`） |
| GET | `/v1/plugins/:id/ui/:page` | 部品で作る画面の中身（`ui`） |
| POST | `/v1/plugins/:id/ui/:page` | 部品で作る画面への操作。新しい画面を返す（`ui`） |
| POST | `/v1/messages/:id/card` | 会話のカードの操作。`{ action, values?, value? }` か `{ say }` |

部品で作る画面が変わると、`GET /v1/events` に `plugin.page.changed`（`{ event: { type, pluginId, pageId } }`。`agentId` はない）が流れる。足した発言の書き換えと削除は、`message.updated`・`message.removed` で流れる。

### 設定の「プラグイン」タブ（`/settings/plugins`）

```text
Home Assistant   v0.1.0   稼働中   フォルダ
  道具: homeassistant   保存あり   画面: ホーム
  ▸ ログ

Telegram 窓口    v0.2.0   稼働中   外部パス（/Users/me/...）
  ⚠ 外部チャット窓口  ⚠ 公開 URL（/webhooks/plugins/telegram/*）
  ▸ 設定を開く   ▸ ログ

実験プラグイン    v0.1.0   読み込み失敗
  マニフェストの apiVersion (2) に対応していません
```

- 読み込み失敗や `degraded` のプラグインがあれば、設定の「プラグイン」タブの見出しに警告の印を出す
- 画面から ZIP・Git での導入、Git からの更新、有効・無効、権限の制限、許可 Bot、削除ができ、その場で反映する。`~/.karakuri/plugins` や `plugins.json` を手で変えたときは、サーバーの再起動で反映する
- プラグインが `ui.settingsTab` を持つ場合は、設定画面の左メニュー下部にも並べる。`ui.pages`（`placement: "sidebar"`）を持つ場合は、会話画面のサイドバーにも並べる

## 11. core・DB・セキュリティの変更

- **DB 移行**：`plugin_kv` テーブルと `plugin_dedupe(plugin_id, bot_id, dedupe_key, expires_at)` テーブルを足す（期限切れの重複排除レコードは起動時と定期的に掃除）
- **DB 移行（続き）**：`plugin_dedupe` は、届けられなかったときに記録を取り消せる（`release`）
- **`MessageAuthor`**：`event` に `pluginId` と `instructionBy: "plugin"` を足し、`channel` 型を足す。`memory-rules.ts` は `channel` を外からの文章として扱い、`BotService.unattended()` は `channel` から始まった実行も含める
- **`PushDevice` / `PushSender`**：`target.kind` を任意の文字列に対応させ、`parseTarget?` を足す
- **`ToolService` / `app.ts`**：`/oauth/callback` のエラー型参照を `@karakuri/core` に移し、MCP 以外の `ToolDriver.login` でもそのまま使えるようにする
- **`protectedPaths`**：`~/.karakuri/plugins`、`~/.karakuri/plugins.json`、`~/.karakuri/plugin-data`、および `plugins.json` で参照している外部プラグインのルートフォルダをすべて加える
- **ログ**：プラグインごとに `Logger` を渡し、サーバーログに `pluginId` を付けて流しつつ、直近 200 行をメモリに保持して設定画面から見られるようにする。秘密の値を出さないよう注意書きを SDK に添える

## 12. 守れないもの

- **インプロセスで動くため、悪意あるプラグインコードは止められない。** `capabilities` やスコープ付きの保存・秘密 API は、事故の防止と権限の可視化が目的であり、OS レベルの隔離ではない。信用できるコードだけを入れる（`mcp-command` と同じ前提）
- **同期的な無限ループやメモリ消費、未捕捉の致命エラーによるプロセス停止。** `setup`・`start`・コールバックの例外は捕捉して隔離するが、同じ Node.js プロセスを共有する以上、リソース枯渇や意図的な破壊までは防げない
- **公開 API（`http:public`）の認証漏れ。** karakuri は署名検証のヘルパーとボディ上限を用意するが、検証を行わないルートを書けば外部から誰でも呼べる
- **外部イベント・外部チャットの中身による誘導。** ユーザー発言と区別し、外部文章の囲みと道具の承認・禁止が効くが、許可済みの道具の範囲でモデルが誘導されるおそれは残る
- **プラグイン UI の見た目による偽装。** iframe やカードは Cookie や他 API に触れられないが、画面上で誤解を招く文言を出すこと自体は防げない
- **ログインを盗まれたら、プラグインを入れられる。** 本人だけが使う前提で、Web からの導入を許しているため。ログインの守り（OIDC・Cloudflare Access）が最後の砦になる
- **読み込み直した古い版のメモリは、再起動まで残る。** 同じプロセスで ESM を読み直すため、古いモジュールは解放されない。`stop()` で止めきれなかったタイマーや接続も残る。気になるときはサーバーを再起動する
- **手で置いたファイルの変更は、再起動まで反映しない。** 画面や API から操作したときだけ、その場で反映する

## 13. 作る順番

どの段階も、そこまでで動かして使える形にする。

1. **Phase 1：土台と道具・プロンプト・フック（#8 の前提）**
   - `packages/plugin-sdk`（型・`definePlugin`・ヘルパー）と `packages/plugins`（探索・マニフェスト検証・`plugins.json`・`PluginManager`・障害隔離）
   - `protectedPaths` の拡張、`/oauth/callback` の汎用化
   - `ToolDriver`・`PromptContributor`・`HookProvider` の登録と `container.ts` / `main.ts` への組み込み
   - `GET /v1/plugins`・`/logs` と、設定画面の「プラグイン」タブ
   - この段階で [#8 Home Assistant 連携](https://github.com/KarakuriAgent/karakuri/issues/8) を第 1 号プラグインとして作り、実機で確かめる
2. **Phase 2：データ保存・秘密・HTTP API**
   - DB 移行（`plugin_kv`）、専用データフォルダ、スコープ付き `SecretStore`
   - `/v1/plugins/:id/api/*`（認証付き）と `/webhooks/plugins/:id/*`（`http:public`）
3. **Phase 3：通知先・外部イベント・外部チャット窓口**
   - `PushSender` の拡張
   - DB 移行（`plugin_dedupe`）、`bots.deliverEvent`（外部文章囲み・重複排除・レート制限）、`bots.sendChannelMessage`、`events.subscribe`
   - #11（webhook）とイベント配信の土台を揃える
4. **Phase 4：Web 画面の拡張**
   - `/plugin-ui/:id/*` の静的配信とサンドボックス CSP
   - `PluginFrame` と `postMessage` ブリッジ（`@karakuri/plugin-sdk/ui`）
   - サイドバーの拡張ページ（`/p/:pluginId/:pageId`）と設定画面のプラグインタブ（`/settings/plugin/:pluginId`）
5. **Phase 5：導入と通し確認、ドキュメント更新**
   - 画面・API からの ZIP / Git 導入、Git からの更新、有効・無効、削除と、動かしたままの反映（複製からの読み込み・失敗時の戻し）
   - SDK の中継（`~/.karakuri/plugins/node_modules/@karakuri/plugin-sdk`）
   - 全拡張ポイントを使うテスト用プラグインでの自動テスト
   - [docs/architecture.md](architecture.md)、[docs/api.md](api.md)、[docs/setup.md](setup.md)、[README.md](../README.md) の更新

### テストで確かめること

- フォルダ配置と `plugins.json` の外部パスの両方から読み込める。`enabled: false` は読み込まない
- `plugins.json` の権限が緩い場合、予約語の `id`、フォルダ外への `entry`、`apiVersion` 不一致を拒否する
- 1 つのプラグインが `import`・`setup`・`start` で失敗しても、本体とほかのプラグインは正常に動き、失敗の理由が `/v1/plugins` に出る
- 宣言していない `capabilities` の登録（例：`http:public` なしで公開ルート登録）は拒否される。`denyCapabilities` で絞れる
- プラグインの `ToolDriver` の `kind` が組み込みや他プラグインの名前空間を侵せない。`system: true` は拒否される
- プラグインの道具にも `ToolPolicy`・承認・`assess`（鍵の禁止など）がそのまま効く
- プラグイン A の `storage.kv` と `secrets` から、プラグイン B や本体のデータ・秘密を読めない・消せない
- 認証付き API（`/v1/plugins/:id/api/*`）はログインなしで 401 になる。公開 API（`/webhooks/plugins/:id/*`）は `http:public` 宣言時のみ応答し、ボディ上限を超える要求を断る
- `bots.deliverEvent` は外部イベントとして入り、同じ `dedupeKey` の二重送信を弾き、1 時間の上限を超えると拒否する
- `HookProvider` の `beforeToolCall` が禁止を緩められず、例外時は安全側に倒れる
- `/plugin-ui/:id/*` はログイン必須でパストラバーサルを弾き、CSP に `sandbox` が付く。ブリッジの `api.request` から、`%2e%2e` や `\` を使っても他プラグインや本体の `/v1/*` を呼べない
- 公開 API は `Content-Length` のない分割送信でも、上限を超えた時点で読むのをやめる。プラグインの認証付き API には、セッションの `Cookie` と `Authorization` が届かない
- 導入したプラグインが `@karakuri/plugin-sdk` を読め、`KarakuriError` が本体と同じクラスになる（tsx の上で確かめる）。CommonJS として読まれる `.js` は拒否する
- Git から更新すると、入口以外のファイルも新しくなる。新しい版の `setup` が失敗したら、前の版に戻る
- クラスで書いたプロンプト・フックのメソッドが残る。1 つの `stop()` が同期で投げても、ほかは止まる
- 削除すると、そのプラグインの KVS・秘密・データフォルダが消える。届けられなかった外部イベントは、同じ `dedupeKey` で送り直せる
- WebSocket 中継はログインなしで断り、`http` なしでは登録できない。中継先にブラウザの `Cookie` と `Authorization` が届かず、プラグインを止めると開いている接続も切れる
- プラグインフォルダ・`plugins.json`・`plugin-data`・外部パスが `protectedPaths` に入り、Bot のコマンド実行から読み書きできない
