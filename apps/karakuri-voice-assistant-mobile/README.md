# karakuri-voice-assistant-mobile

Karakuri のリアルタイム音声対話モード（`WS /v1/voice`）に接続する Android アプリと、Android ツール MCP・自律通知ミラーリングを担う Python Companion Bridge です。

- **Android アプリ (`android/`)**
  - パッケージ ID: `app.karakuri.voiceassistant`（表示名: `Karakuri Voice`）
  - Even Realities G2（BLE LC3 マイク・HUD 字幕同期表示）、EarFun Clip 2（SPP タップ起動・割り込み）、Android `AudioRecord`（ハードウェア AEC）に対応。
  - 通話中に Bot が道具の承認を求めると、通話バーと通知に「承認」「拒否」の 2 択を出します（声で答えても可）。ロック中の「承認」はロック解除を求めます。
  - 認証は Karakuri Web の「設定 → 一般 → 個人用 API トークン（`krk_...`）」または WebView OIDC ログイン（`krk_session`）に対応。
- **Companion Bridge (`bridge/`)**
  - Karakuri の `GET /v1/events`（SSE）を購読し、予定実行などの自律完了通知・承認待ち通知を Android / Even G2 へ配信。
  - `POST /mcp`（Streamable HTTP MCP）で Android ツール群（`android_*`）を Karakuri の Bot に公開。
  - 主な環境変数: `KARAKURI_BASE_URL`, `KARAKURI_API_TOKEN`, `KARAKURI_DB_PATH`（任意）。

## ビルド・テスト方針

- Android のビルドとユニットテストは GitHub Actions（`.github/workflows/build-mobile-apk.yml`）で行います。
- 署名付き Release APK を出力するには、リポジトリ Secrets に以下 4 つを設定してください：
  - `SIGNING_KEYSTORE_BASE64`
  - `SIGNING_STORE_PASSWORD`
  - `SIGNING_KEY_ALIAS`
  - `SIGNING_KEY_PASSWORD`
- Bridge のユニットテストはローカルでも実行できます：
  ```sh
  cd apps/karakuri-voice-assistant-mobile/bridge
  python3 tests/test_bridge.py -v
  ```
