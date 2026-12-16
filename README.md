# karakuri

pi-agent-core をコアにしたエージェント API サーバー。設定からチャットまで全部 HTTP API で操作する。

## 構成

```
packages/
  core/          ドメイン型・ポート・ユースケース（pi に依存しない）
  engine-pi/     AgentEngine / ModelCatalog の pi 実装（pi-agent-core + pi-ai）
  store-sqlite/  永続化（node:sqlite、API キーは AES-256-GCM で暗号化）
  store-memory/  テスト用
apps/
  server/        Hono の HTTP API、SaaS OIDC 認証、DI の組み立て（container.ts）、Web の配信
  web/           Web クライアント（Vite + React + Tailwind）。チャット画面と全設定の画面
```

依存の向きは `server → (engine-pi | store-*) → core` の一方向のみ。core は pi を import しない。

| 差し替えポイント（core/src/ports） | v0 の実装 | 将来 |
|---|---|---|
| `AgentEngine` | `PiAgentEngine`（1 実行ごとに `Agent` を作る・状態は持たない） | 別エンジン |
| `ModelCatalog` | `PiModelCatalog`（pi-ai のカタログ + `/models` の探索） | |
| `Stores` / `SecretStore` | SQLite | Postgres、Keychain など |
| `ToolProvider` | なし | MCP、組み込みツール、skills |
| `PromptContributor` | なし | skills の一覧、メモリ |
| `HookProvider` | なし | ツール実行の権限確認 |
| 認証（server/src/auth） | SaaS OIDC（BFF＋セッションクッキー） | |

拡張は `createContainer(cfg, { toolProviders, promptContributors, hookProviders })` で差し込み、`AgentProfile.tools` / `skills` で有効にする。

## 起動

```sh
pnpm install
cp .env.example .env   # OIDC と公開 URL を設定
pnpm build:web         # Web クライアントをビルド（apps/web/dist）
pnpm start             # http://127.0.0.1:8670 で API と Web を配信
```

- データは `~/.karakuri/`（`karakuri.db` / `master.key`）
- 起動時に omlx（:8000）と ollama（:11434）を探して、応答があれば自動登録する。チャットに使えるモデルも登録し、エージェントが無ければ `default` を作る（優先は omlx。埋め込み用のモデルは除外）
  - omlx は API キーが必要。`.env` に `OMLX_API_KEY` を入れるか、設定画面の「API キー」から登録して「モデル取得」を押す
  - 自動登録したプロバイダーを削除すると、次からは再登録しない

### 自動起動（launchd）

```sh
scripts/service.sh install    # ログイン時に自動起動し、落ちても再起動する（local.karakuri）
scripts/service.sh restart    # .env やサーバーのコードを変えたあと
scripts/service.sh status     # logs / uninstall もある
```

ログは `~/.karakuri/logs/karakuri.log`。Web だけの変更は `pnpm build:web` で反映される。
`.env` の `OIDC_ISSUER` が `http://127.0.0.1:8699` の間は、模擬 IdP も一緒に起動する。

### Cloudflare なしで画面を触る（模擬 IdP）

```sh
# .env: KARAKURI_PUBLIC_URL=http://127.0.0.1:8670,http://localhost:5173
#       OIDC_ISSUER=http://127.0.0.1:8699  OIDC_CLIENT_ID=karakuri-dev  OIDC_ALLOW_INSECURE=1
pnpm mock-idp     # 確認なしで KARAKURI_ALLOWED_EMAILS の先頭のユーザーとしてログインさせる
pnpm dev          # サーバー（tsx watch）
pnpm dev:web      # Vite（http://localhost:5173、/v1 と /auth はサーバーへ転送）
```

模擬 IdP は開発専用。本体からは import していない。

## 認証（SaaS OIDC のみ）

BFF 方式を使う。サーバーが OIDC の Authorization Code + PKCE でログインし、ブラウザには HttpOnly のセッションクッキー（`krk_session`）だけを渡す。トークンはブラウザに出さない。

- 未ログインで画面を開くと `/auth/login` に、API は 401 になる
- ログインできるのは `KARAKURI_ALLOWED_EMAILS` のメールアドレスだけ（許可リストから外すと、既存のセッションも即座に無効になる）
- クッキーで認証した状態変更リクエスト（POST/PUT/PATCH/DELETE）は、`Origin` が公開 URL と一致しないと 403（CSRF 対策）
- DB にはセッショントークンのハッシュだけを保存する。期限は `KARAKURI_SESSION_TTL_HOURS`（既定 168 時間）
- 同じ IdP が発行した JWT（aud = client_id）を `Authorization: Bearer` で送っても受け付ける。将来のネイティブアプリや CLI 用（Hermes のモバイルと同じ方式）
- cloudflared は 127.0.0.1 から接続してくるため、ループバックからのアクセスも特別扱いしない

### Cloudflare Access の設定

1. Zero Trust → Access → Applications → **SaaS** → OIDC でアプリを作る
   - Redirect URL：`https://karakuri.0235.app/auth/callback`（開発でも使うなら `http://localhost:5173/auth/callback` も追加）
   - Scopes：openid / email / profile
   - Allow ポリシー：本人のメールアドレスのみ
2. 表示される Client ID / Client Secret / Issuer を、`.env` の `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` / `OIDC_ISSUER` に設定する
3. `KARAKURI_PUBLIC_URL=https://karakuri.0235.app`、`KARAKURI_ALLOWED_EMAILS=<本人>` を設定する
4. トンネルの Public Hostname を `http://127.0.0.1:8670` に向ける（Self-hosted の Access アプリは前段に置かない。置くと、将来ネイティブアプリから Bearer で API を呼べなくなる）

ログアウトは karakuri 側のセッションだけを消す。Cloudflare の SSO が有効な間は、もう一度ログインすると確認なしで入れる。

## API（v0）

| メソッド | パス | |
|---|---|---|
| GET | `/healthz` | 認証不要 |
| GET | `/auth/login?returnTo=`、`/auth/callback` | OIDC ログイン |
| POST | `/auth/logout` | ログアウト |
| GET | `/auth/me` | ログイン中のユーザー（未ログインなら 401） |
| GET | `/v1/me` | 認証されたユーザー |
| GET/PUT | `/v1/settings` | `defaultAgentId` はチャット用エージェントの ID（変更不可）。`mainBotId` はメインの Bot（メイングループの Bot だけ。`null` で未指定）。`timezone`（例：`Asia/Tokyo`。既定はサーバーと同じ） |
| GET | `/v1/catalog/providers`、`/v1/catalog/providers/:catalog/models` | pi-ai の組み込みカタログ |
| GET/POST | `/v1/providers` | |
| POST | `/v1/providers/from-catalog` | `{"catalog":"anthropic"}` で kind / baseUrl / apiKeyEnv を自動で埋める |
| GET/PUT/DELETE | `/v1/providers/:id` | GET は API キーを返さず `hasApiKey` だけ返す |
| PUT/DELETE | `/v1/providers/:id/secret` | `{"apiKey":"..."}`（暗号化して保存） |
| POST | `/v1/providers/:id/discover` | 候補の一覧。`{"register":"all"}` か `{"register":["id",...]}` で登録。登録済みのモデルも更新する（下記） |
| POST | `/v1/providers/:id/test?model=` | 疎通テスト |
| GET/POST | `/v1/models` | ID は `provider/modelId` |
| GET/PUT/DELETE | `/v1/models/:id` | `thinking` は、省略すると今の値を残し、`null` で消す |
| POST | `/v1/models/:id/detect-thinking` | 思考のオン・オフを切り替える方法を実際に試し、見つかれば保存する |
| GET/POST | `/v1/agents` | チャット用と Bot の両方。最初の 1 体がチャット用（`kind: "chat"`）、以後は Bot になる |
| GET/PUT/DELETE | `/v1/agents/:id` | チャット用は削除できない（409） |
| GET/PUT/DELETE | `/v1/agents/:id/avatar` | アイコン（Bot も同じ）。JPEG・PNG・WebP の画像ファイルをそのまま送る（512KB まで。色は `?color=%23rrggbb`、省略すると画像から決まる）。JSON の `{"image": data URL, "color"?}` でもよい |
| GET/POST | `/v1/bots` | Bot だけ。`description`（ほかの Bot に見せる役割）、`messaging`（Bot 間の送受信。既定は true）、`groupId`（省略するとメイングループ）。一覧は `state: {unread, running, waiting, error?}` を含む |
| POST | `/v1/bots/abort-all` | すべての Bot を止め、順番待ちも取り消す |
| GET/POST | `/v1/groups` | Bot のグループ。やりとりできるのは同じグループの中だけ |
| PATCH/DELETE | `/v1/groups/:id` | `{"name"?,"order"?}`。メイングループ（`main`）と、Bot が残っているグループは削除できない |
| GET/PUT/DELETE | `/v1/bots/:id` | 削除すると会話も消える |
| GET | `/v1/bots/:id/chat` | Bot Chat（なければ作る）。`activeRunId` と、順番待ちの `pending` を含む |
| GET | `/v1/bots/:id/chat/messages?limit=&before=` | 履歴。`{messages, hasMore}`。`before` はメッセージ ID |
| POST | `/v1/bots/:id/chat/messages` | `{"text","images"?}`。すぐ 202 で `{inboxId, status, runId?}` を返す |
| POST | `/v1/bots/:id/chat/abort` | 今の実行だけを止める。順番待ちのものは続けて実行される |
| POST | `/v1/bots/:id/chat/read` | 既読にする |
| POST | `/v1/bots/:id/chat/reset` | 会話を最初からにする。中期記憶も外れる |
| GET/POST | `/v1/bots/:id/memory` | 中期記憶（今やっていること）。`?status=archived` で外れたもの。追加は `{"text","due"?}` |
| PATCH/DELETE | `/v1/bots/:id/memory/:itemId` | 編集した項目は自動で書き換わらず、消した項目は同じ根拠から復活しない |
| POST | `/v1/bots/:id/memory/refresh` | 今すぐ更新する（202。結果は `/v1/events`）。実行中なら 409 |
| GET | `/v1/bots/:id/memory/revisions` | 更新の履歴。変更案と、却下した理由を含む |
| POST | `/v1/bots/:id/memory/revisions/:revisionId/restore` | その更新の前の状態に戻す |
| GET | `/v1/events` | 全チャット共通の SSE |
| GET/POST | `/v1/sessions` | 話題ごとのチャット。相手は常にチャット用エージェント |
| GET/PATCH/DELETE | `/v1/sessions/:id` | GET は `activeRunId` を含む |
| GET | `/v1/sessions/:id/messages` | 履歴 |
| POST | `/v1/sessions/:id/messages` | `{"text","images"?}`。`Accept: text/event-stream` で SSE、それ以外は完了後に JSON |
| POST | `/v1/sessions/:id/abort` | 中断 |
| GET | `/v1/runs/:runId/events` | SSE の再購読（終了後 5 分間はリプレイ可能） |

SSE のイベント：`run.started` / `message.started` / `text.delta` / `thinking.delta` / `tool.started` / `tool.updated` / `tool.completed` / `message.completed` / `run.completed` / `run.failed`

実行は HTTP 接続から独立している。SSE が切れても実行は最後まで走り、結果は保存される。同じセッションで同時に実行できるのは 1 本までで、2 本目は 409 `busy` になる。

### チャットと Bot

| | チャット（`/v1/sessions`） | Bot（`/v1/bots`） |
|---|---|---|
| エージェント | 1 体で固定 | 何体でも |
| 会話 | 話題ごとに何本でも | Bot ごとに 1 本を続ける |
| 実行中の送信 | 409 `busy` | 受け付ける |
| ほかとのやりとり | なし | `message_agent` ツールで Bot 同士 |

- Bot に届いたものは、受信箱（`inbox`）に保存してから順に実行する。ユーザーのメッセージが先
- 送信の `status`：`started`（実行を開始）/ `steering`（実行中の会話に追加。入ると `message.injected`）/ `queued`（順番待ち）。`steering` でも、会話に入る前に実行が終われば次の実行に回る
- `message_agent` は非同期。相手の最終回答が送信元の会話に届き、送信元がもう一度動く。互いの履歴は見えない
- 1 つのユーザーメッセージから生まれる Bot 間のメッセージは、返信も含めて 20 件まで。同じ相手への同じ依頼は断り、返信への自動返信はしない
- サーバーの再起動で中断した実行は、やり直さずに失敗として送信元に伝える。順番待ちのものは再開する
- `/v1/events` のデータは `{agentId, sessionId?, event}`。リプレイはしないので、`ready` を受け取ってから `/chat` を読み直し、`activeRunId` があれば `/v1/runs/:runId/events` で追いつく
- モデルに渡すのは、直近 10〜20 やりとりと中期記憶だけ。履歴は DB にすべて残る。更新は返信の後に裏で行い、`memory.updating` / `memory.updated` / `memory.failed` を `/v1/events` に流す（[設計](docs/bot-memory.md)）
- `/v1/sessions` のチャットは切り詰めない

### モデルに渡すメッセージと思考

- メッセージは、送信者と受信日時を付けて `<message from="user" at="…">…</message>` の形で渡す。DB と API の本文はそのまま
- OpenAI 互換サーバーのモデルでは、`thinking.control` で思考の切り替え方を指定する（`effort` / `toggle` / `template`）。omlx では `discover` で自動で入る。ほかのサーバーで、わからなければ `detect-thinking` で判定できる
- 深さはエージェントの `thinkingLevel`（`off` / `minimal` / `low` / `medium` / `high` / `xhigh`）で指定する。モデルにない深さは、近いものに置き換わる
- `discover` の `register` は、プロバイダーが返した項目（omlx なら、コンテキスト長・最大出力・画像対応・思考の深さ）をすべて上書きする。**手で変えた値も上書きする。** 返ってこない項目（料金など）は今の値を残す。起動時の自動登録は、新しいモデルを足すだけで、登録済みのモデルは変えない
- 同じツール呼び出しが 3 回失敗するか、応答が 50 回に達した実行は、止めて `run.failed` にする

### 例：Claude を追加する

設定画面からの手順：プロバイダー → 追加 → カタログから「anthropic」を選んで API キーを入力 → モデル → 追加。pi-ai 0.73.1 のカタログには Claude 5 系がまだ入っていないので、モデルは手で登録する（例：`claude-sonnet-5-5`、コンテキスト長 200000、推論と画像入力にチェック）→ エージェント → 作成（2 体目以降は Bot になる）。

## テスト

```sh
pnpm test       # pi-ai の faux プロバイダーを使った E2E と、模擬 IdP を使った OIDC のテスト
pnpm typecheck  # サーバーと Web の両方
```
