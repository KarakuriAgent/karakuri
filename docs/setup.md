# 導入と運用

手元での開発環境から、Cloudflare Access を使った外部公開、macOS での自動起動、クラウドモデルの追加までをまとめています。

環境変数の一覧は [.env.example](../.env.example) もあわせて参照してください。

## データとローカルモデルの自動登録

- データは `~/.karakuri/` に保存されます（SQLite の `karakuri.db` と暗号化鍵 `master.key`）。置き場所は `KARAKURI_DATA_DIR`、暗号化鍵は `KARAKURI_SECRET_KEY`（base64 の 32 バイト）で変更できます
- 起動時に手元の omlx（`:8000`）と ollama（`:11434`）を探し、応答があればプロバイダーとして自動登録します
  - チャットに使えるモデルも自動で登録します（埋め込み・リランク用のモデルは除外）
  - チャット用エージェントが無ければ自動作成します（優先は omlx。ID は `default`、同 ID の Bot があれば `chat`）
  - omlx で API キーが必要な場合は、`.env` に `OMLX_API_KEY` を設定するか、設定画面の「プロバイダー」→「API キー」から登録して「モデル取得」を押してください
  - 自動登録されたプロバイダーを削除すると、次回の起動からは再登録しません
  - 自動登録を無効にする場合は `.env` に `KARAKURI_LOCAL_PROVIDERS=none` を設定します

## 認証（SaaS OIDC）

認証には SaaS OIDC の BFF（Backend for Frontend）方式を使います。サーバー側で Authorization Code + PKCE によるログインを行い、ブラウザには HttpOnly のセッションクッキー（`krk_session`）だけを渡します。トークンはブラウザに出しません。

- 未ログインで画面を開くと `/auth/login` にリダイレクトし、API（`/v1/*`）は `401` を返します
- ログインできるのは `KARAKURI_ALLOWED_EMAILS` に含まれるメールアドレスだけです。許可リストから外すと、既存のセッションも即座に無効になります
- クッキー認証での状態変更リクエスト（`POST` / `PUT` / `PATCH` / `DELETE`）は、`Origin` ヘッダーが `KARAKURI_PUBLIC_URL` と一致しないと `403` を返します（CSRF 対策）
- DB にはセッショントークンの SHA-256 ハッシュだけを保存します。有効期限は `KARAKURI_SESSION_TTL_HOURS`（既定 168 時間）です
- 同じ IdP が発行した JWT（`aud` が `OIDC_CLIENT_ID` と一致するもの）を `Authorization: Bearer` ヘッダーで送っても受け付けます。将来のネイティブアプリや CLI 向けの仕組みです
- `cloudflared` は `127.0.0.1` から接続してくるため、ループバックからのアクセスも特別扱いしません

## Cloudflare Access の設定

1. Cloudflare Zero Trust → Access → Applications → **SaaS** → OIDC でアプリを作成する
   - Redirect URL：`https://karakuri.example.com/auth/callback`（開発用の Vite でも使うなら `http://localhost:5173/auth/callback` も追加）
   - Scopes：`openid` / `email` / `profile`
   - Allow ポリシー：許可する本人のメールアドレスのみ
2. 表示される Client ID / Client Secret / Issuer を、`.env` の `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` / `OIDC_ISSUER` に設定する
3. `.env` に `KARAKURI_PUBLIC_URL=https://karakuri.example.com` と `KARAKURI_ALLOWED_EMAILS=<メールアドレス>` を設定する
4. Cloudflare Tunnel の Public Hostname を `http://127.0.0.1:8670` に向ける
   - Self-hosted の Access アプリは前段に置かないでください。置くと、将来ネイティブアプリから `Bearer` で API を呼べなくなります

ログアウトは karakuri 側のセッションだけを消します。Cloudflare の SSO セッションが有効な間は、もう一度ログインすると確認なしで入れます。

## 自動起動（macOS / launchd）

macOS では `scripts/service.sh` を使って launchd（ラベル `local.karakuri`）に登録できます。ログイン時に自動起動し、落ちた場合も再起動します。

```sh
scripts/service.sh install    # 登録して起動（事前に .env が必要）
scripts/service.sh restart    # .env やサーバーのコードを変えたあと
scripts/service.sh status     # 状態を確認
scripts/service.sh logs       # ログを追う
scripts/service.sh uninstall  # 解除
```

- ログは `~/.karakuri/logs/karakuri.log` に出力されます
- Web 画面だけの変更は `pnpm build:web` で反映され、サーバーの再起動は不要です
- `.env` の `OIDC_ISSUER` が `http://127.0.0.1:8699` の間は、模擬 IdP もあわせて起動します
- 実行する Node.js のパスは既定で `/opt/homebrew/bin/node` です（環境変数 `NODE_BIN` で上書きできます）

## 開発時の起動（模擬 IdP・ホットリロード・テスト）

Cloudflare なしでサーバーと Web 画面をホットリロードしながら開発する場合は、開発用の模擬 IdP を使います。模擬 IdP は開発・テスト専用で、karakuri 本体からは import していません。

`.env` に次を設定します（Vite の URL も `KARAKURI_PUBLIC_URL` に含めます）。

```env
KARAKURI_PUBLIC_URL=http://127.0.0.1:8670,http://localhost:5173
KARAKURI_ALLOWED_EMAILS=dev@example.com
OIDC_ISSUER=http://127.0.0.1:8699
OIDC_CLIENT_ID=karakuri-dev
OIDC_ALLOW_INSECURE=1
```

別々のターミナルで起動します。

```sh
pnpm mock-idp     # 確認なしで KARAKURI_ALLOWED_EMAILS の先頭ユーザーとしてログインさせる（:8699）
pnpm dev          # サーバー（tsx watch、:8670）
pnpm dev:web      # Vite（http://localhost:5173。/v1 と /auth はサーバーへ転送）
```

テストと型チェックは次のコマンドで実行します。

```sh
pnpm test       # pi-ai の faux プロバイダーを使った E2E と、模擬 IdP を使った OIDC のテスト
pnpm typecheck  # サーバーと Web の両方
```

## 例：Claude（Anthropic）を追加する

設定画面からクラウドモデルを追加する手順の例です。

1. 左下の設定ボタンから「プロバイダー」を開き、「プロバイダーを追加」を押す
2. カタログから `anthropic` を選び、API キーを入力して「追加」を押す（空にすると環境変数 `ANTHROPIC_API_KEY` を参照します）
3. 「プロバイダー」の「モデル取得」を押し、使うモデルを選んで登録する
   - 一覧はプロバイダーの API から取るので、新しいモデルも出ます。どのプロバイダーも同じです
   - API から取れないとき（キーがない、一覧の API がないなど）は、理由と、`pi-ai` に組み込まれた古い一覧を表示します。出てこないモデルは「モデル」タブから手動で追加できます
   - 「長さ不明」と出たモデルは、仮のコンテキスト長で登録されます。「モデル」タブで直してください
4. 「エージェント」タブから「Bot を作成」（またはチャット用エージェントが未作成なら「チャット用を作成」）で、登録したモデルを割り当てる

## コマンドを実行させる

macOS だけで使えます。最初から登録されているので、Bot の編集画面の「コマンド実行」で「コマンドの実行」などを選びます。選ぶまで、Bot はコマンドを使えません。どの Bot にも使わせないときは、設定の「道具」で無効にします。

- 保存すると、その Bot 専用の作業フォルダ（`~/karakuri-work/<Bot の ID>`）ができます。最初は、ここのほかは読み書きできず、ネットにもつながりません
- 変えるときは、Bot の編集画面の「コマンドの設定」を開きます。使えるフォルダ、ネット、環境変数（トークンなどの秘密も）、危険なコマンドの扱いを Bot ごとに決められます
- まとめて消す・外に送る・公開するなどのコマンドは、最初は承認を求めます。それ以外は別の AI が判定し、`ls` や `cat` のような読むだけのものはそのまま実行します
- karakuri のデータとソース、`~/.ssh` やキーチェーンなどは、どの設定でも触れません

許可したフォルダの中は守れません。大事なものは git などで戻せるようにしておいてください。ほかに守れないものは [docs/command-execution.md](command-execution.md#8-守れないもの) にあります。

## 予定で動かす

Bot の編集画面で「予定」の道具を選ぶと、その Bot に会話で頼んで登録できます。会話のメニューにも「予定」が出て、自分で時刻と指示を登録できます。すべての Bot の分は、設定の「予定」で見られます。

時刻になると Bot の会話にメッセージが届きます。音やスマホへの通知はまだ出ないので、目覚ましには使えません。

- **使う道具は「許可」か「自動」に**：承認が必要な道具を使うと、許可するまでその Bot は次の仕事を始めません。承認待ちは、メインの Bot の会話にも出ます
- **Bot が書いた指示は、確認してください**：「内容を確認した」を押すまで、カレンダーへの書き込みのような変更は自動判定で止まりやすくなります。繰り返しの予定は会話のカードで、1 回だけの予定は予定の画面で確認できます。知らせるだけの予定なら、確認しなくても困りません
- **先にスクリプトを動かす**：「コマンドの実行」を選んだ Bot で使えます。出力が空か、最後の行が `{"wakeAgent": false}` なら Bot は動きません。それ以外は、出力を添えて Bot を動かします

Mac がスリープしている間は動きません。起きたときに、1 回だけの予定は必ず、繰り返しは次の回までの半分を過ぎていなければ最後の 1 回だけ動きます。

## スキルを使う

仕事の手順を書いた `SKILL.md` を、Bot に持たせられます。最初は何も入っていません。

1. 設定の「スキル」で「追加」を押し、`SKILL.md` の入ったフォルダを選ぶか、名前・説明・手順を書く
2. Bot の編集画面の「スキル」で選んで保存する

Bot が常に見ているのは、名前と説明だけです。説明には「何を・どんなときに」を短く書いてください。読まずに進めるときは、「◯◯のスキルを使って」と頼みます。

- 置き場所は `~/.karakuri/skills/<名前>/` です。フォルダを直接コピーしても使えます
- 付属のスクリプトを動かすには、その Bot に「コマンドの実行」も要ります。ネットを使うものは「コマンドの設定」でオンにします
- 外から入手したものは、中身を読んでから追加してください。選んだ Bot は、その手順に従って動きます

スクリプトが `python` というコマンドや Python のライブラリを使うときは、専用の環境を 1 度だけ用意します。スキルを選んだすべての Bot が使います。

```sh
/opt/homebrew/bin/python3 -m venv ~/.karakuri/skills/.venv
~/.karakuri/skills/.venv/bin/pip install openpyxl   # 必要なものを並べる
```

## Web 検索を使う

設定の「道具」で「道具を追加」→「Web」を選び、検索の提供元を決めます。登録したら、Bot の編集画面で「Web 検索」と「ページの読み取り」を選びます。

- **SearXNG（自分のサーバー）**：[公式の手順](https://docs.searxng.org/admin/installation.html)で立て、その URL を入力します。`settings.yml` で JSON を有効にしておいてください

  ```yaml
  search:
    formats:
      - html
      - json
  ```

- **Brave Search**：[Brave の管理画面](https://api-dashboard.search.brave.com/)で API キーを作り、入力します。検索語は Brave に送られます
- **検索は使わない**：ページの読み取りだけを使えます

「ページの読み取り」は最初は「自動」（別の AI が毎回判定）です。遅いと感じたら「許可」に変えられますが、ページに仕込まれた指示で情報を外に送らされる危険は上がります。

## MCP サーバーをつなぐ

設定の「道具」で「道具を追加」を選びます。登録したら、Bot の編集画面で使う道具を選びます。道具の説明はそのままモデルに届くので、信用できるサーバーだけをつないでください。

- **MCP（URL）**：URL と認証（なし・トークン・ログイン・鍵だけのログイン）を入力します。「ログイン（OAuth）」では「保存してログイン」で相手の画面に移り、許可すると戻ってきます
- **MCP（コマンド）**：`~/.karakuri/mcp.json` に書いてから、画面で名前を選びます。画面からコマンドは登録できません。**囲いの外で、あなたと同じ権限で動きます**

  ```json
  {
    "mcpServers": {
      "files": {
        "command": "npx",
        "args": ["-y", "@modelcontextprotocol/server-filesystem@<版>", "/Users/me/docs"],
        "env": { "API_KEY": "必要なら" }
      }
    }
  }
  ```

  自分だけが読めるようにします（`chmod 600 ~/.karakuri/mcp.json`）。中身を変えたら、画面の「更新」を押してください

道具が多いサーバーでは、「道具」を開いて、Bot に見せるものだけにチェックを残せます。

道具の途中でサーバーが質問してくると、会話にカードが出て、答えるまで 12 時間待ちます。その間、その Bot は次の仕事を始められません。サーバーが Bot の AI モデルを使いたいと言ってきたときも、送る文章を見て決められます。毎回たずねるか、いつも許可・拒否するかは、「道具」を開いた中の「AI モデルの利用」で選びます。

手順書（スキル）を配るサーバーでは、「スキル」を開き、中身を見てから取り込めます。画面を用意しているサーバーでは、道具を使うと会話の中に出ます。画面は karakuri から切り離して動かし、外との通信は、あなたが許した先だけです。

サーバーのリソース（ファイルやデータ）が変わったときに Bot を動かすこともできます。Bot の編集画面で「リソースの読み取り」を選び、Bot のメニューの「変更の見張り」で、見張る URI と、変わったらどうするかを登録します。変更を知らせるサーバーだけで使えます。つながっていない間の変更は届きません。
