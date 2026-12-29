# karakuri

自分専用の AI エージェントを自分のマシンで動かすためのアプリです。API サーバー、Web 画面（PC・スマホ対応）、Android アプリで構成されています。

## できること

- **ずっと続く「Bot」と話題ごとの「チャット」**：役割ごとの Bot を複数作ってグループ内で連携させたり（ファイルの受け渡しもできます）、単発の調べもの用にチャットを分けたりできます。画像の添付、途中でのモデル・思考レベル切り替え、NSFW の非表示、長いチャットの自動要約に対応しています
- **中期・長期記憶と会話検索**：今やっていることを自動で整理する中期記憶と、過去の会話から事実やユーザー像をローカルでまとめる長期記憶を備えています。文字どおりの会話検索も画面と道具の両方から使えます
- **道具（ツール）と承認**：Web 検索、ページ読み取り、画像生成、コマンド実行・ファイル読み書き（macOS、作業フォルダ保護つき）、MCP サーバー接続（MCP Apps・OAuth 対応）が使えます。道具ごとに「許可・自動判定・承認・禁止」を設定できます。MCP サーバーが途中で出した確認も、質問と結果が会話に残ります。Bot から選択肢のボタン付きで質問させたり、発言に絵文字のリアクションを付けさせたりもできます
- **予定と通知**：繰り返し・1 回限りの予定で Bot を自律実行でき、知らせることがなければ静かに終わります。許した予定からは、Bot が 1 回限りの予定を足せます。返信・失敗・承認待ちはブラウザ（Web Push）や Android アプリ（暗号化 FCM）に通知します
- **音声通話**：`speech.cpp` や内蔵 `chibi-tts`（カスタム `.gguf` 対応）などの音声プロバイダーを組み合わせて、割り込み・言い足し・声での承認・Focus mode に対応したリアルタイム音声通話ができます
- **スキルと外部プラグイン**：手順書（`SKILL.md`）を Bot ごとに持たせられるほか、外部プラグインで道具・画面・会話のカード・イベント窓口・API などを ZIP や Git からその場で追加できます
- **Web 画面と Android アプリ**：ブラウザから使える Web 画面に加え、クライアントを共有する Android アプリ（`apps/mobile`、共有メニュー・ウィジェット・バックグラウンド通話対応）を用意しています
- **ローカル・クラウド両対応**：omlx や ollama などのローカルモデルと、Anthropic などのクラウドモデルを組み合わせて使えます。設定から会話まで HTTP API からも操作できます

## 公式プラグイン

KarakuriAgent が公式に用意している外部プラグインです。いずれも設定の「プラグイン」画面から Git URL を入れて導入・更新できます（[入れ方](docs/setup.md#外部プラグインを入れる)）。

| プラグイン | 概要 |
|---|---|
| [karakuri-zenmai-plugin](https://github.com/KarakuriAgent/karakuri-zenmai-plugin)（ぜんまい） | 会話を振り返って「後で確かめること」を拾い、必要なときだけ Bot から先回りして話しかけます（[設計](docs/proactive.md)） |
| [karakuri-memo-plugin](https://github.com/KarakuriAgent/karakuri-memo-plugin)（メモ） | Markdown メモの作成・検索・タグ管理を、画面と Bot の道具の両方から使えます |
| [karakuri-deskduet-plugin](https://github.com/KarakuriAgent/karakuri-deskduet-plugin)（デスクトップ操作） | 別 PC の Linux デスクトップ（[deskduet](https://github.com/fcwu/deskduet)）を Bot が操作でき、ライブ画面からいつでも操作を奪えます |
| [karakuri-home-assistant-plugin](https://github.com/KarakuriAgent/karakuri-home-assistant-plugin)（Home Assistant） | Home Assistant の機器確認・操作を Bot に提供します（鍵の操作は既定で禁止） |
| [karakuri-tile-location-plugin](https://github.com/KarakuriAgent/karakuri-tile-location-plugin)（Tile 位置情報） | Tile の位置と移動履歴を地図で見られ、登録地への出入りや見張り依頼で Bot を起こせます |
| [karakuri-route-plugin](https://github.com/KarakuriAgent/karakuri-route-plugin)（経路と移動時間） | Google Maps と NAVITIME で所要時間と経路を調べ、予定に対する移動予定や重なりを見つけます |
| [karakuri-google-extra-plugin](https://github.com/KarakuriAgent/karakuri-google-extra-plugin)（Google の補助） | Google 公式の MCP にない機能を足します。Gmail の添付ファイルを、Bot の作業フォルダに保存できます |
| [karakuri-muse-plugin](https://github.com/KarakuriAgent/karakuri-muse-plugin)（Muse） | 自分の Meta Muse を Bot の 1 人として、いつもの画面で話せます。Muse から話しかけてきたことも届き、選んだ karakuri の道具を使わせることもできます |
| [karakuri-voice-assistant](https://github.com/KarakuriAgent/karakuri-voice-assistant)（音声アシスタント） | Android のアプリから Bot と声で話せます。Bot の返信や承認待ちをスマホに届けて読み上げ、Bot がスマホの画面を読んで操作することもできます（導入時の「リポジトリ内のフォルダ」は `plugin`） |

## 画面

PC 画面

![PC 画面](docs/images/desktop.png)

スマホ画面

<img src="docs/images/mobile.png" alt="スマホ画面" width="320">

## はじめ方

必要なもの：**Node.js 24 以上**、**pnpm**

手元ですぐ試すには、同梱の開発用模擬 IdP を使うのが最短です。

### 1. インストールとビルド

```sh
git clone https://github.com/KarakuriAgent/karakuri.git
cd karakuri
pnpm install
pnpm build:web
```

### 2. `.env` の作成

リポジトリ直下に `.env` を作成します（外部公開や Cloudflare Access の設定は [docs/setup.md](docs/setup.md) を参照）。

```env
KARAKURI_PUBLIC_URL=http://127.0.0.1:8670
KARAKURI_ALLOWED_EMAILS=dev@example.com
OIDC_ISSUER=http://127.0.0.1:8699
OIDC_CLIENT_ID=karakuri-dev
OIDC_ALLOW_INSECURE=1
```

### 3. 起動して開く

別々のターミナルで模擬 IdP とサーバーを起動し、`http://127.0.0.1:8670` を開きます。

```sh
# ターミナル 1（開発用の模擬 IdP）
pnpm mock-idp
```

```sh
# ターミナル 2（API と Web 画面を配信）
pnpm start
```

起動時に手元の omlx（8000）や ollama（11434）が見つかれば自動で登録されます。モデルを用意してメインの Bot を作れば使い始められます。開発モード、macOS の自動起動、Android アプリや各種機能の設定は [docs/setup.md](docs/setup.md) を参照してください。

## しくみの概要

- **単一サーバーとローカル保存**：API サーバー（Node.js / Hono）が Web 画面（React）も配信します。データと暗号化した API キーは `~/.karakuri/` の SQLite に保存されます
- **Web と Android の共通クライアント**：通信や状態管理を `packages/client` にまとめ、`apps/web` と `apps/mobile`（Expo）の両方から利用します
- **画面を閉じても止まらない実行**：エージェントの実行（`pi-agent-core` / `pi-ai`）は HTTP 接続から切り離されており、途中で閉じても処理と保存を続けます
- **OIDC 認証と拡張しやすい構造**：本番は Cloudflare Access などの OIDC IdP で認証し、ドメイン層（`packages/core`）はエンジン・保存先・道具と分離されています

## ドキュメント

- **導入・全般**：[setup.md](docs/setup.md)（導入と運用）・[api.md](docs/api.md)（HTTP API）・[architecture.md](docs/architecture.md)（構成）
- **会話・記憶**：[bot-ui.md](docs/bot-ui.md)・[bot-memory.md](docs/bot-memory.md)・[long-term-memory.md](docs/long-term-memory.md)・[chat-compaction.md](docs/chat-compaction.md)・[conversation-search.md](docs/conversation-search.md)・[model-override.md](docs/model-override.md)
- **道具・拡張**：[tools.md](docs/tools.md)・[tool-approval.md](docs/tool-approval.md)・[web-tools.md](docs/web-tools.md)・[image-generation.md](docs/image-generation.md)・[command-execution.md](docs/command-execution.md)・[file-tools.md](docs/file-tools.md)・[shared-folder.md](docs/shared-folder.md)・[uploads.md](docs/uploads.md)・[skills.md](docs/skills.md)・[mcp.md](docs/mcp.md)・[plugins.md](docs/plugins.md)・[proactive.md](docs/proactive.md)
- **自動化・通知・音声・アプリ**：[schedule.md](docs/schedule.md)・[notifications.md](docs/notifications.md)・[voice.md](docs/voice.md)・[mobile-app.md](docs/mobile-app.md)
