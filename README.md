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
  server/        Hono の HTTP API、認証、DI の組み立て（container.ts）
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
| `Authenticator`（server） | Cloudflare Access JWT、Bearer | OIDC（ネイティブアプリ用） |

拡張は `createContainer(cfg, { toolProviders, promptContributors, hookProviders })` で差し込み、`AgentProfile.tools` / `skills` で有効にする。

## 起動

```sh
pnpm install
cp .env.example .env   # 必要に応じて編集
pnpm start             # 開発時は pnpm dev
```

- 待ち受けは既定で `127.0.0.1:8670`
- データは `~/.karakuri/`（`karakuri.db` / `master.key` / `api.key`）
- 起動時に omlx（:8000）と ollama（:11434）を探して、応答があれば自動登録する。チャットに使えるモデルも登録し、エージェントが無ければ `default` を作る（優先は omlx。埋め込み用のモデルは除外）
  - omlx は API キーが必要。`.env` に `OMLX_API_KEY` を入れるか、`PUT /v1/providers/omlx/secret` → `POST /v1/providers/omlx/discover {"register":"all"}`
  - 自動登録したプロバイダーを削除すると、次からは再登録しない

## 認証（Cloudflare Access）

cloudflared は 127.0.0.1 から接続してくるため、**ループバックからのアクセスも信用しない**。すべてのリクエストで次のどちらかを要求する。

1. **Cloudflare Access の JWT**：`Cf-Access-Jwt-Assertion` ヘッダーか `CF_Authorization` クッキーを、チームの JWKS を使って検証する（iss / aud / exp を確認）
2. **Bearer トークン**：`~/.karakuri/api.key`。ローカルの CLI やスクリプト用

### 設定手順

1. Zero Trust → Access → Applications → **Self-hosted** でアプリを作る（例: `karakuri.0235.app`）
   - Allow ポリシー：Include = 自分のメールアドレス
   - CLI やボットから使う場合：**Service Token** を発行し、`Service Auth` ポリシーに追加する
2. アプリの **Application Audience (AUD) Tag** を `CF_ACCESS_AUD` に、`<team>.cloudflareaccess.com` を `CF_ACCESS_TEAM_DOMAIN` に設定する
3. 念のため `KARAKURI_ALLOWED_EMAILS`（と `KARAKURI_ALLOWED_SERVICE_TOKENS`）を設定する
4. トンネルの Public Hostname を `http://127.0.0.1:8670` に向ける

クライアントからの呼び方：

```sh
# ブラウザ: Access のログイン後、クッキーで自動的に通る
# CLI（Service Token）: エッジで JWT に変換される
curl -H "CF-Access-Client-Id: $ID" -H "CF-Access-Client-Secret: $SECRET" https://karakuri.0235.app/v1/me
# ローカル
curl -H "Authorization: Bearer $(cat ~/.karakuri/api.key)" http://127.0.0.1:8670/v1/me
```

## API（v0）

| メソッド | パス | |
|---|---|---|
| GET | `/healthz` | 認証不要 |
| GET | `/v1/me` | 認証された主体 |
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

pi-ai 0.73.1 のカタログには Claude 5 系がまだ入っていないので、モデルは手で登録する。

```sh
K="Authorization: Bearer $(cat ~/.karakuri/api.key)"; U=http://127.0.0.1:8670
curl -H "$K" -d '{"catalog":"anthropic"}' -H 'content-type: application/json' $U/v1/providers/from-catalog
curl -H "$K" -X PUT -d '{"apiKey":"sk-ant-..."}' -H 'content-type: application/json' $U/v1/providers/anthropic/secret
curl -H "$K" -H 'content-type: application/json' $U/v1/models -d '{
  "providerId":"anthropic","modelId":"claude-sonnet-5-5","contextWindow":200000,"maxTokens":64000,
  "reasoning":true,"input":["text","image"]}'
curl -H "$K" -H 'content-type: application/json' $U/v1/agents -d '{
  "id":"sonnet","name":"Sonnet","modelId":"anthropic/claude-sonnet-5-5","thinkingLevel":"low","systemPrompt":"..."}'
```

## テスト

```sh
pnpm test       # pi-ai の faux プロバイダーを使った E2E と認証のテスト
pnpm typecheck
```
