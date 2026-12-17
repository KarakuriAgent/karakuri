# karakuri

自分専用の AI エージェントを自分のマシンで動かすためのアプリです。API サーバーと、PC・スマホの両方から使える Web 画面で構成されています。

現在開発中のため、使える道具（ツール）は現在時刻の確認・Web 検索・ページの読み取り・画像の生成・コマンドの実行（macOS のみ）・予定の登録と、MCP サーバーの道具です。今後の予定は [GitHub Issues](https://github.com/KarakuriAgent/karakuri/issues) で管理しています。

## できること

### ずっと続く「Bot」とグループ

- 1 本の会話がずっと続く「Bot」を役割ごとに複数作れます。アプリを開いた直後は、メインの Bot の会話が表示されます
- Bot はグループに分けられ、同じグループ内の Bot 同士で仕事を頼み合えます
- Bot やエージェントにはアイコン画像を設定できます。画面の吹き出しの色もアイコンに合わせて変わります
- 応答の生成中でも追加のメッセージを送れます

### 話題ごとの「チャット」

- 単発の質問や調べものなど、話題ごとに分けて残したいやりとりには通常のチャットを使えます

### 中期記憶（今やっていること）

- Bot は会話の中から「今やっていること」や予定を自動で整理して覚えます
- 会話が長くなっても、直近のやりとりと中期記憶だけをモデルに渡すため、手元のローカルモデルでも応答が重くなりにくくなっています（履歴自体はすべて DB に残ります）
- 記憶の内容は画面から確認・編集・追加でき、更新履歴から以前の状態に戻せます

### 予定（定期実行とリマインド）

- 毎朝の確認のような繰り返しと、「明日の 9 時に教えて」のような 1 回だけの予定で、Bot を動かせます。画面からも、Bot に頼んでも登録できます（[使い方](docs/setup.md#予定で動かす)）
- 先にスクリプトを動かし、知らせることがあるときだけ Bot を起こせます
- 止まっていた間の分は、1 回だけの予定なら必ず、繰り返しなら間に合う最後の 1 回だけ、起動したときに動かします

### 通知

- 画面を閉じていても、返信・失敗・承認待ちをスマホや PC に知らせます。押すとその会話が開きます（[使い方](docs/setup.md#スマホや-pc-に通知する)）

### 道具（ツール）

- 使う道具を、Bot の編集画面で 1 つずつ選べます（「現在時刻」と「コマンド実行」は最初から入っています。追加や無効化は設定の「道具」から）
- Web を検索し、ページの本文を読めます。検索の提供元は、自分で立てた SearXNG か Brave Search から選べます（[設定のしかた](docs/setup.md#web-検索を使う)）
- 画像を作り、会話に出せます。作った画像を元に直すこともできます。Antigravity CLI・Codex CLI のサブスクか、Gemini・OpenAI の API を使います（[設定のしかた](docs/setup.md#画像を作る)）
- Mac の上でコマンドを実行できます。読み書きできるのは Bot ごとの専用フォルダと、自分で足したフォルダだけです。時間のかかるものは裏で動かせます（[設定のしかた](docs/setup.md#コマンドを実行させる)）
- 道具ごとに「許可・自動・承認が必要・禁止」を選べます。「自動」では別の AI が使う直前に判定し（判定の AI と目安は、共通と Bot ごとに設定できます）、「承認が必要」では会話のカードで許可か拒否を選びます
- 承認のカードには、何をしようとしているかの AI の要約が付きます。「今後も許可・拒否」で登録したり、決める前に AI に質問したりもできます
- ほかの Bot が承認や答えを待っているときは、メインの Bot の会話にも同じカードが出て、その場で決められます
- MCP サーバーをつなぎ、その道具を使えます（URL かコマンドで接続。OAuth のログインにも対応。コマンドの書き方は [docs/setup.md](docs/setup.md)）
- 道具の実行中・結果・失敗は会話にカードで表示され、開くと引数と結果を読めます
- 長い結果は、モデルには一部だけを渡して応答が重くなるのを防ぎます（全文は画面で読めます）

### スキル（手順書）と外部プラグイン

- 仕事の手順を書いた `SKILL.md` を登録し、Bot ごとに持たせられます。Bot は、当てはまる依頼を受けたときだけ読んで従います
- 画面から、フォルダごとの追加・新規作成・編集・削除ができます。最初は何も入っていません（[使い方](docs/setup.md#スキルを使う)）
- 付属のスクリプトは、コマンド実行と同じ守りの中で動きます
- 外部プラグインで、道具・通知先・外部イベント／チャット窓口・独自の API や画面を足せます。画面から ZIP か Git で入れると、その場で動きます（[使い方](docs/setup.md#外部プラグインを入れる)・[設計](docs/plugins.md)）

### ローカルモデル・クラウドモデルの両対応

- 手元のマシンで動くローカルモデル（omlx、ollama など）と、Anthropic などのクラウドモデルを組み合わせて使えます
- モデルの思考（thinking）のオン・オフや深さをエージェントごとに設定できます
- 設定から会話まで、すべて HTTP API でも操作できます

## 画面

PC 画面

![PC 画面](docs/images/desktop.png)

スマホ画面

<img src="docs/images/mobile.png" alt="スマホ画面" width="320">

## はじめ方

必要なもの：**Node.js 24 以上**、**pnpm**

karakuri は認証の設定が必須です。手元ですぐ画面を試すには、同梱の開発用模擬 IdP を使うのが最短です。上から順に実行するとブラウザで画面を開けます。

### 1. インストールと Web 画面のビルド

```sh
git clone https://github.com/KarakuriAgent/karakuri.git
cd karakuri
pnpm install
pnpm build:web
```

### 2. `.env` の作成

リポジトリ直下に `.env` を作り、次の内容を書きます（外部公開や Cloudflare Access を使う場合は [docs/setup.md](docs/setup.md) を参照してください）。

```env
KARAKURI_PUBLIC_URL=http://127.0.0.1:8670
KARAKURI_ALLOWED_EMAILS=dev@example.com
OIDC_ISSUER=http://127.0.0.1:8699
OIDC_CLIENT_ID=karakuri-dev
OIDC_ALLOW_INSECURE=1
```

### 3. 起動

別々のターミナルで、模擬 IdP と karakuri サーバーを起動します。

```sh
# ターミナル 1（開発用の模擬 IdP）
pnpm mock-idp
```

```sh
# ターミナル 2（API と Web 画面を http://127.0.0.1:8670 で配信）
pnpm start
```

### 4. ブラウザで開く

ブラウザで `http://127.0.0.1:8670` を開くと、模擬 IdP で自動的にログインして最初の画面が表示されます。

- 起動時に手元の omlx（ポート 8000）や ollama（ポート 11434）が見つかれば、プロバイダーとモデルが自動で登録されます（omlx に API キーが必要な場合は `.env` に `OMLX_API_KEY` を書くか、設定画面から登録してください）
- モデルが見つからなかった場合は、設定画面からプロバイダーとモデルを追加してください
- モデルが用意できたら、画面の案内に従ってメインの Bot を作成すると使い始められます

ホットリロードしながらの開発、Cloudflare Access を使った外部公開、macOS の自動起動、Claude の追加手順は [docs/setup.md](docs/setup.md) にまとめています。

## しくみの概要

- **単一サーバーとローカル保存**：API サーバー（Node.js / Hono）がビルド済みの Web 画面（React）もまとめて配信します。会話履歴や設定は `~/.karakuri/` の SQLite に保存され、API キーは暗号化されます
- **画面を閉じても止まらない実行**：エージェントの実行（`pi-agent-core` / `pi-ai`）は HTTP 接続から切り離されているため、途中でページを閉じても最後まで処理して結果を保存します
- **外部 IdP による認証**：本番運用では Cloudflare Access などの OIDC プロバイダーでログインし、許可したメールアドレスだけを通します。開発用の模擬 IdP は本体から分離されています
- **拡張しやすい分離構造**：ドメインロジック（`packages/core`）はモデル実行エンジンや保存先と切り離されており、道具の種類やフックを後から差し込める設計になっています

## ドキュメント

- [docs/setup.md](docs/setup.md) — 導入と運用（認証、Cloudflare Access、launchd での自動起動、開発用の模擬 IdP・テスト、Claude の追加）
- [docs/api.md](docs/api.md) — HTTP API 一覧と動作の決まり（チャット、Bot、中期記憶、SSE、思考の設定）
- [docs/architecture.md](docs/architecture.md) — パッケージ構成、依存の向き、差し替えポイント
- [docs/bot-memory.md](docs/bot-memory.md) — 構造化メッセージ・思考の設定・中期記憶の設計と測定結果
- [docs/bot-ui.md](docs/bot-ui.md) — メインの Bot・グループ・画面の設計
- [docs/tools.md](docs/tools.md) — 道具（ツール）の設計
- [docs/tool-approval.md](docs/tool-approval.md) — 道具を使う前の承認・自動判定・禁止の設計
- [docs/web-tools.md](docs/web-tools.md) — Web 検索とページの読み取りの設計
- [docs/image-generation.md](docs/image-generation.md) — 画像の生成の設計
- [docs/command-execution.md](docs/command-execution.md) — コマンド実行の設計
- [docs/skills.md](docs/skills.md) — スキル（手順書）の設計
- [docs/schedule.md](docs/schedule.md) — 定期実行とリマインドの設計
- [docs/notifications.md](docs/notifications.md) — スマホへの通知の設計
- [docs/mcp.md](docs/mcp.md) — MCP 接続の設計（道具・リソース・定型文・OAuth・途中の質問・変更の見張り・長い処理・スキルの取り込み・画面）
- [docs/plugins.md](docs/plugins.md) — 外部プラグイン機構の設計（道具・プロンプト・フック・通知先・外部イベント・チャット窓口・保存・HTTP API・Web 画面）
