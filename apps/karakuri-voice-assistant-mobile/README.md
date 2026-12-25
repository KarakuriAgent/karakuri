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

## Bot にスマホを使わせる

Bot がスマホの画面と通知を読み、アプリを開き、押したり文字を入れたりできます。操作している間は通知が出て、「止める」で止められます。仕組みと制限は [docs/android-tools.md](../../docs/android-tools.md)。

1. アプリの設定で「Android ツールを Karakuri に公開」をオンにし、「アクセシビリティの設定を開く」から Karakuri Voice を有効にする。有効にできないときは、スマホの設定でアプリの情報を開き、右上のメニューから「制限付き設定を許可」を選ぶ
2. 「Bot が使うアプリを選択」で、読んでよいアプリを選ぶ。最初はどれも読めない
3. 通話していないときにも使うなら、「音声アシスタントの起動中以外も使う」をオンにする
4. Karakuri の「設定 → 道具」で、Bridge の MCP の道具を「更新」し、Bot に `android_*` を選ぶ

ほかの制限（すべてのアプリ、ロック中、座標での操作など）も、同じ画面で 1 つずつ外せます。送信や削除のボタンだけ承認を求める設定の例は、[設計書の 5 章](../../docs/android-tools.md#5-安全)にあります。

読んだ画面は会話の履歴に残り、Bot のモデルに送られます。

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
