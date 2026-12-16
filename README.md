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
| GET/PUT | `/v1/settings` | `defaultAgentId` |
| GET | `/v1/catalog/providers`、`/v1/catalog/providers/:catalog/models` | pi-ai の組み込みカタログ |
| GET/POST | `/v1/providers` | |
| POST | `/v1/providers/from-catalog` | `{"catalog":"anthropic"}` で kind / baseUrl / apiKeyEnv を自動で埋める |
| GET/PUT/DELETE | `/v1/providers/:id` | GET は API キーを返さず `hasApiKey` だけ返す |
| PUT/DELETE | `/v1/providers/:id/secret` | `{"apiKey":"..."}`（暗号化して保存） |
| POST | `/v1/providers/:id/discover` | 候補の一覧。`{"register":"all"}` か `{"register":["id",...]}` で登録 |
| POST | `/v1/providers/:id/test?model=` | 疎通テスト |
| GET/POST | `/v1/models` | ID は `provider/modelId` |
| GET/PUT/DELETE | `/v1/models/:id` | |
| GET/POST | `/v1/agents` | |
| GET/PUT/DELETE | `/v1/agents/:id` | |
| GET/POST | `/v1/sessions` | `{"agentId"?}`（省略時は defaultAgentId） |
| GET/PATCH/DELETE | `/v1/sessions/:id` | GET は `activeRunId` を含む |
| GET | `/v1/sessions/:id/messages` | 履歴 |
| POST | `/v1/sessions/:id/messages` | `{"text","images"?}`。`Accept: text/event-stream` で SSE、それ以外は完了後に JSON |
| POST | `/v1/sessions/:id/abort` | 中断 |
| GET | `/v1/runs/:runId/events` | SSE の再購読（終了後 5 分間はリプレイ可能） |

SSE のイベント：`run.started` / `message.started` / `text.delta` / `thinking.delta` / `tool.started` / `tool.updated` / `tool.completed` / `message.completed` / `run.completed` / `run.failed`

実行は HTTP 接続から独立している。SSE が切れても実行は最後まで走り、結果は保存される。同じセッションで同時に実行できるのは 1 本までで、2 本目は 409 `busy` になる。

### 例：Claude を追加する

設定画面からの手順：プロバイダー → 追加 → カタログから「anthropic」を選んで API キーを入力 → モデル → 追加。pi-ai 0.73.1 のカタログには Claude 5 系がまだ入っていないので、モデルは手で登録する（例：`claude-sonnet-5-5`、コンテキスト長 200000、推論と画像入力にチェック）→ エージェント → 作成。

## テスト

```sh
pnpm test       # pi-ai の faux プロバイダーを使った E2E と、模擬 IdP を使った OIDC のテスト
pnpm typecheck  # サーバーと Web の両方
```
