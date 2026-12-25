# Hermes Mobile Companion Bridge (`bridge/`)

Android アプリ（`android/`）と Hermes Agent を常駐 WebSocket（JSON-RPC 2.0）で接続する中継サーバーです。

## 機能

1. **Bot Chat 自動ミラー（最終結果のみ）**
   - Hermes Gateway（`/api/ws`）に常駐接続し、指定プロファイルの `Bot Chat` から確定メッセージ（`message.complete`）だけを抽出して Android へ配信します（`reasoning` / `tool` / `delta` は送信しません）。
2. **SQLite 永続キュー（TTL & Ack 再送）**
   - スマホ圏外・切断中の通知を保持し、再接続時に TTL 内の未配信メッセージだけを自動再送します（3件以上はまとめ読みモード）。
3. **MCP サーバー（HTTP `/mcp` & stdio `mcp_stdio.py`）**
   - 組み込みツール: `mobile_notify` / `mobile_device_state` / `mobile_recent_history`
   - 動的ツール: 接続中 Android 端末が `node.register` で登録した `android_*` ツールをそのまま Hermes の MCP ツールとして公開・実行します。結果の `text` と `image` は MCP の文字と画像に、`ok: false` は `isError` になります。端末が登録し直すと、公開する一覧も置き換わります。
4. **HTTP API**
   - `GET /health`
   - `GET /v1/nodes`
   - `GET /v1/history`
   - `POST /v1/notify`（cron や外部スクリプトからの直接通知用）
   - `WS /ws/node`（Android 常駐ノード接続用）

## セットアップ

```bash
cd bridge
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

## 環境変数

| 変数名 | 説明 | 例 |
|---|---|---|
| `BRIDGE_HOST` | バインドアドレス | `0.0.0.0` |
| `BRIDGE_PORT` | ポート番号 | `8765` |
| `BRIDGE_AUTH_TOKEN` | Android / MCP / HTTP 共通 Bearer トークン | `secret-random-token` |
| `BRIDGE_DB_PATH` | SQLite DB ファイルパス | `companion_bridge.db` |
| `HERMES_HOME` | ローカル Hermes ホーム（設定すると OIDC 不要の読み取り専用 SQLite WAL 監視で Bot Chat を自動検知・推奨） | `/Users/kohei/.hermes` |
| `HERMES_BASE_URL` | リモート Hermes Dashboard URL（別ホスト稼働時の WS 購読用） | `https://hermes.example.com` |
| `HERMES_BEARER_TOKEN` | Hermes Bearer トークン（任意） | `...` |
| `HERMES_SESSION_TOKEN` | Hermes Session トークン（任意） | `...` |
| `HERMES_CF_CLIENT_ID` | Cloudflare Access Client ID（任意） | `...` |
| `HERMES_CF_CLIENT_SECRET` | Cloudflare Access Client Secret（任意） | `...` |
| `BRIDGE_SUBSCRIBED_PROFILES` | 初期購読プロファイル（カンマ区切り） | `robo-kanon` |
| `BRIDGE_FORWARD_PC_REPLIES` | PC/Web 手動会話の返答も転送するか（既定 `false`） | `false` |
| `BRIDGE_DEFAULT_TTL_SECONDS` | 未配信キューの有効期限秒（既定 `600`） | `600` |
| `BRIDGE_SUMMARY_MAX_CHARS` | 読み上げテキスト最大文字数（既定 `150`, `0` で無制限） | `150` |

## 起動

```bash
BRIDGE_HOST=0.0.0.0 BRIDGE_PORT=8765 BRIDGE_AUTH_TOKEN=your-secret \
HERMES_BASE_URL=https://hermes.example.com \
python3 -m hermes_mobile_bridge.server
```

## Hermes MCP 設定例（stdio 経由）

```json
{
  "mcpServers": {
    "android-companion": {
      "command": "python3",
      "args": ["-m", "hermes_mobile_bridge.mcp_stdio"],
      "env": {
        "PYTHONPATH": "/path/to/hermes-voice-assistant-mobile/bridge",
        "BRIDGE_URL": "http://127.0.0.1:8765",
        "BRIDGE_AUTH_TOKEN": "your-secret"
      }
    }
  }
}
```

## テスト

```bash
cd bridge
python3 -m unittest discover -s tests -v
```
