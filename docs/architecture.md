# アーキテクチャ

karakuri のパッケージ構成、依存の向き、差し替えポイントをまとめています。

## パッケージ構成

```text
packages/
  core/          ドメイン型・ポート・ユースケース（pi に依存しない）
  engine-pi/     AgentEngine / ModelCatalog の pi 実装（pi-agent-core + pi-ai）
  tools-basic/   設定のいらない組み込みの道具（現在時刻、予定）
  tools-web/     Web 検索（SearXNG・Brave Search）とページの読み取り
  tools-image/   画像の生成（Antigravity CLI・Codex CLI・Gemini API・OpenAI API）
  tools-mcp/     MCP サーバーへの接続
  tools-command/ コマンドの実行（MXC による囲い、危険なコマンドの判定、裏での実行）とファイルの道具。macOS のみ
  skills-fs/     スキル（手順書）をフォルダから読み書きする
  memory-longterm/ 長期記憶（過去の会話の索引と、それを探す道具。索引は memory.db）
  push-web/      端末への通知（Web Push）
  push-fcm/      スマホのアプリへの通知（FCM）
  plugin-sdk/    外部プラグイン向けの公開型定義・ヘルパー・UI ブリッジ
  plugins/       外部プラグインの探索・検証・ライフサイクル・スコープ分離管理
  store-sqlite/  永続化（node:sqlite、API キーは AES-256-GCM で暗号化）
  store-memory/  テスト用のインメモリ実装
  client/        Web とアプリで共有するクライアント（API・イベント・状態・React のフック）。ブラウザや端末の機能はポートで受け取る
apps/
  server/        Hono の HTTP API、SaaS OIDC 認証、DI の組み立て（container.ts）、Web の配信
  web/           Web クライアント（Vite + React + Tailwind）。チャット画面と全設定の画面。中身の多くは packages/client
  mobile/        スマホのアプリ（Expo + Expo Router）。開発中。中身の多くは packages/client
```

## 依存の向き

依存の向きは `server → (engine-pi | store-* | tools-* | skills-fs | memory-longterm | push-web | push-fcm | plugins) → core` の一方向だけです。

- `packages/core` は `pi-agent-core` や `pi-ai` を import しません
- 具体的な実装の組み立ては `apps/server/src/container.ts` に集約しています
- 画面の側は `apps/web`・`apps/mobile` → `packages/client` → `@karakuri/core/types` の向きです。`packages/client` はブラウザの機能に直接触らず、`ClientPlatform`（`packages/client/src/ports.ts`）で受け取ります（[docs/mobile-app.md](mobile-app.md) の 4 章）

## 差し替えポイントと拡張

`packages/core/src/ports/index.ts` に定義したポートを差し替えることで、エンジン・保存先・ツールなどを独立して入れ替えられる構造にしています。

| 差し替えポイント | 現在の実装 | 将来の拡張例 |
|---|---|---|
| `AgentEngine` | `PiAgentEngine`（1 実行ごとに `Agent` を作り、状態を持たない） | 別エンジン |
| `ModelCatalog` | `PiModelCatalog`（各社の API でモデルを探し、`pi-ai` のカタログで補う） | |
| `Stores` / `SecretStore` | SQLite（`packages/store-sqlite`） | Postgres、Keychain など |
| `ToolDriver`（道具の種類） | `basicTools`・`scheduleTools`（`packages/tools-basic`）、`webTools`（`packages/tools-web`）、`imageTools`（`packages/tools-image`）、`commandTools`（`packages/tools-command`）、`mcpHttpTools`・`mcpCommandTools`（`packages/tools-mcp`） | Home Assistant など |
| `CommandSandbox`（コマンドの囲い） | `MxcSandbox`（macOS の Seatbelt。専用の子プロセスで動かす） | VM、Linux など |
| `SkillStore`（スキルの置き場所） | `FsSkillStore`（`packages/skills-fs`。`~/.karakuri/skills` のフォルダ） | |
| `PushSender`（通知の届け方） | `webPush`（`packages/push-web`）、`fcmPush`（`packages/push-fcm`。`KARAKURI_FCM_SERVICE_ACCOUNT` があるとき） | APNs（iPhone のアプリ） |
| `PromptContributor` | なし | 長期記憶など |
| `HookProvider` | なし | ツール実行の記録など（承認と禁止は、フックではなく `ToolGate` が道具の包みの中で行う） |
| 認証（`apps/server/src/auth`） | SaaS OIDC（BFF + セッションクッキー / Bearer JWT） | |

拡張は `createContainer(cfg, { toolDrivers, promptContributors, hookProviders })` で差し込み、道具は、種類（`ToolDriver`）からユーザーが提供元を登録し、`AgentProfile.tools` でエージェントごとに選びます。スキルは `AgentProfile.skills` で選び、1 つでもあれば `SkillService` が道具 `read_skill` を足します（Bot 間の `message_agent` と同じく、提供元を持たない道具です）。

## 関連する設計ドキュメント

- [docs/bot-memory.md](bot-memory.md) — 構造化メッセージ・思考の設定・会話の切り詰めと中期記憶
- [docs/chat-compaction.md](chat-compaction.md) — チャットの compact（入らなくなるときだけ要約する）
- [docs/long-term-memory.md](long-term-memory.md) — 長期記憶（過去の会話の索引・検索・今後の取り込みと整理）
- [docs/conversation-search.md](conversation-search.md) — 会話の検索（左メニューと、言葉で探す道具）
- [docs/bot-ui.md](bot-ui.md) — メインの Bot・グループ・画面の設計
- [docs/model-override.md](model-override.md) — チャット画面からの動的なモデル・思考レベル変更の設計
- [docs/tools.md](tools.md) — 道具（ツール）の設計
- [docs/tool-approval.md](tool-approval.md) — 道具を使う前の承認・自動判定・禁止の設計
- [docs/image-generation.md](image-generation.md) — 画像の生成の設計
- [docs/command-execution.md](command-execution.md) — コマンド実行の設計
- [docs/file-tools.md](file-tools.md) — ファイルの読み書きと検索の設計
- [docs/shared-folder.md](shared-folder.md) — Bot どうしの共有フォルダの設計
- [docs/skills.md](skills.md) — スキル（手順書）の設計
- [docs/mcp.md](mcp.md) — MCP 接続の設計
- [docs/schedule.md](schedule.md) — 定期実行とリマインドの設計
- [docs/webhooks.md](webhooks.md) — 外からの合図（webhook）で Bot を動かす設計
- [docs/notifications.md](notifications.md) — スマホへの通知の設計
- [docs/mobile-app.md](mobile-app.md) — モバイルアプリ（Expo）と、Web と共有するクライアントの設計
- [docs/plugins.md](plugins.md) — 外部プラグイン機構の設計（道具・プロンプト・フック・通知先・外部イベント・チャット窓口・保存・HTTP API・Web 画面）
- [docs/proactive.md](proactive.md) — 先回りして動く Bot の設計（別リポジトリのプラグインで作る）
- [docs/voice.md](voice.md) — 音声対話モード（リアルタイム音声通話・speech.cpp 連携）の設計
