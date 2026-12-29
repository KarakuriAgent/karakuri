# HTTP API と動作の決まり

設定から会話まで、すべての操作を HTTP API で行えます。認証のしくみについては [docs/setup.md](setup.md) を参照してください。

## エンドポイント一覧

### ヘルスチェック・認証・設定

| メソッド | パス | 説明 |
|---|---|---|
| GET | `/healthz` | 認証不要。稼働確認とバージョンを返す |
| GET | `/auth/login?returnTo=`、`/auth/callback` | OIDC ログイン |
| POST | `/auth/logout` | ログアウト |
| GET | `/auth/me` | セッションでログイン中のユーザー（未ログインなら 401） |
| GET | `/oauth/callback` | MCP の認可サーバーからの戻り先。`/settings/tools?login=ok&provider=<ID>` か `?login=denied\|expired\|failed` に移す |
| GET | `/oauth/client-metadata.json` | MCP の認可サーバーに見せる karakuri の情報。ログイン不要 |
| GET | `/v1/me` | 認証されたユーザー（セッションまたは Bearer） |
| GET / PUT | `/v1/settings` | `defaultAgentId`（チャット用エージェントの ID。変更不可）、`mainBotId`（メイングループの Bot のみ。`null` で未指定）、`approvalJudge`（自動判定。`{"modelId"?,"guide"?}`。`modelId` を省略すると Bot と同じモデル、`null` で既定に戻す）、`timezone`（IANA 名、例：`Asia/Tokyo`。既定はサーバーと同じ） |

### プロバイダー・モデル・カタログ

| メソッド | パス | 説明 |
|---|---|---|
| GET | `/v1/catalog/providers`、`/v1/catalog/providers/:catalog/models` | `pi-ai` の組み込みカタログ一覧 |
| GET / POST | `/v1/providers` | プロバイダー一覧・作成 |
| POST | `/v1/providers/from-catalog` | `{"catalog":"anthropic"}` などで `kind` / `baseUrl` / `apiKeyEnv` を自動入力して作成 |
| GET / PUT / DELETE | `/v1/providers/:id` | 取得・更新・削除。GET は API キーを返さず `hasApiKey` のみ返す |
| PUT / DELETE | `/v1/providers/:id/secret` | `{"apiKey":"..."}` を暗号化して保存・削除 |
| POST | `/v1/providers/:id/discover` | プロバイダーの API から取ったモデル候補の一覧 `{"models":[...],"warning"?}`。`{"register":"all"}` または `{"register":["id",...]}` で登録・更新（詳細は後述） |
| POST | `/v1/providers/:id/test?model=` | 短い補完による疎通テスト |
| GET / POST | `/v1/models` | モデル一覧・作成。ID は `provider/modelId` |
| GET / PUT / DELETE | `/v1/models/:id` | 取得・更新・削除。`thinking` は省略すると現在値を維持、`null` で削除 |
| POST | `/v1/models/:id/detect-thinking` | 思考のオン・オフを切り替える方法を試して、見つかれば保存する（OpenAI 互換モデル用） |

### エージェント・グループ

| メソッド | パス | 説明 |
|---|---|---|
| GET / POST | `/v1/agents` | チャット用と Bot の両方。最初の 1 体がチャット用（`kind: "chat"`）、以後は Bot になる |
| GET / PUT / DELETE | `/v1/agents/:id` | 取得・更新・削除。チャット用エージェントは削除不可（409） |
| GET / PUT / DELETE | `/v1/agents/:id/avatar` | アイコン（Bot も同じ）。JPEG・PNG・WebP をそのまま送る（512KB まで。色は `?color=%23rrggbb`、省略時は画面側で画像から決定）、または JSON `{"image": data URL, "color"?}` |
| GET / DELETE | `/v1/agents/:id/files?path=` | 作業フォルダの中の一覧 `{root, path, entries: [{name, kind, size, modifiedAt}], truncated?}`（`kind` は `dir`・`file`・`link`・`other`）／削除（フォルダは中身ごと、リンクはリンクだけ）。`path` は作業フォルダからの相対で、省くと根。Bot とチャット用エージェントの両方。作業フォルダを持つ道具を選んでいなければ 404 |
| GET / PUT | `/v1/agents/:id/files/content?path=` | ファイルの中身（50 MB まで）。画像と文字はその場で見せ、ほかと `&download` 付きは保存になる。版は `ETag`。PUT は中身をそのまま送り、親のフォルダがなければ作る。`If-Match` で違う版なら 409、`If-None-Match: *` ですでにあれば 409 |
| POST | `/v1/agents/:id/files/folder`、`/v1/agents/:id/files/move` | フォルダを作る `{"path"}`／名前の変更と移動 `{"from","to"}`。行き先にすでにあれば 409 |
| GET / POST | `/v1/groups` | Bot のグループ一覧・作成。やりとりできるのは同じグループの中だけ |
| PATCH / DELETE | `/v1/groups/:id` | `{"name"?,"order"?,"leadBotId"?}` で更新。`leadBotId` はそのグループのメインの Bot（左メニューの上に並べる。そのグループの Bot だけ。メイングループは `/v1/settings` の `mainBotId` で指定する。`null` で未指定に戻す）。メイングループ（`main`）と、Bot が残っているグループは削除不可（409） |
| GET | `/v1/groups/:id/shares` | グループの中の Bot どうしの共有 `[{id, groupId, ownerId, to, access, folder, path, createdAt}]`。`to` は相手の Bot の ID で、`null` は全員。`folder` は共有フォルダからの相対 |
| PATCH / DELETE | `/v1/groups/:id/shares/:shareId` | `{"to"?, "access"?}`（`access` は `read` か `write`）で相手と権限を変える／共有を終えてコピーを消す |
| （同じ） | `/v1/groups/:id/files…` | グループの共有フォルダの中。`/v1/agents/:id/files…` と同じ形 |

### 道具（ツール）

| メソッド | パス | 説明 |
|---|---|---|
| GET | `/v1/tool-kinds` | 登録できる種類と、その設定項目（`fields`）。`type: "select"` の選択肢は `options`、ほかの項目の値で出し分けるものは `when` |
| GET / POST | `/v1/tool-providers` | 提供元の一覧・登録（`{"id","kind","name","enabled"?,"config"?}`）。1 つしか登録できない種類の 2 つ目は 409 |
| GET / PUT / DELETE | `/v1/tool-providers/:id` | 取得・更新（省略した項目は維持）・削除。使っている Bot があるときと、システムの道具（`system: true`）の削除は 409（`enabled: false` で無効化できる） |
| PUT / DELETE | `/v1/tool-providers/:id/secrets/:name` | `{"value":"..."}` を暗号化して保存・削除。値は返さず、保存済みの名前だけを `secrets` で返す |
| POST | `/v1/tool-providers/:id/refresh` | 道具の一覧を取り直す。登録や変更の後に呼ぶ。つながらなくても 200 で、理由は `check.error` |
| POST | `/v1/tool-providers/:id/login` | OAuth のログインを始める。`{"url"}` を返すので、ブラウザでその URL に移る |
| DELETE | `/v1/tool-providers/:id/login` | ログアウト。karakuri からトークンを消す |
| GET | `/v1/tool-providers/:id/prompts` | サーバーが用意した定型文（`[{"name","label"?,"description"?,"args"}]`）。見られる種類では、提供元に `prompts: true` が付く |
| POST | `/v1/tool-providers/:id/prompts/get` | `{"name","args"?}` から文章を作る。`{"text","images"}` を返すだけで、送らない |
| POST | `/v1/tool-providers/:id/prompts/complete` | `{"name","arg","value","args"?}` から引数の候補を返す |
| GET | `/v1/tool-providers/:id/skills` | サーバーが配るスキル。`local` は取り込み済みの手元の名前、`changed` はその後に変わったか、`problem` は取り込めない理由 |
| GET | `/v1/tool-providers/:id/skills/preview?uri=` | 取り込む前に見せる、全部のファイルの中身と `digest`。`edited` は、入れ替えると消える手元の変更 |
| POST | `/v1/tool-providers/:id/skills/import` | `{"uri","name","digest","replace"?}`。`digest` は見せた中身のもので、変わっていれば 409。`replace` は同じ取り込み元のものだけを入れ替える |
| GET | `/v1/tool-providers/:id/logs` | サーバーが送ってきた警告以上のログの新しい 200 行。メモリにだけあり、再起動で消える |
| GET | `/v1/agents/:id/tool-secrets` | `settings` で秘密にした項目の名前と、保存済みか（`[{"name","saved"}]`）。値は返さない |
| PUT | `/v1/agents/:id/tool-secrets/:name` | `{"value":"..."}` を暗号化して保存。先に `settings` に項目が要る。項目や Bot を消すと、値も消える |
| GET | `/v1/apps/:id` | サーバーが用意した画面に渡すもの（引数・結果・道具の定義）。ID は `toolResult` の `appId`。`blocked` は、まだ許していない通信先 |
| GET | `/v1/apps/:id/frame` | 画面の HTML。CSP で囲ってある |
| POST | `/v1/apps/:id/allow` | 画面が宣言した通信先を、提供元ごとに許す |
| POST | `/v1/apps/:id/tools` | 画面からの道具の呼び出し。`{"name","args","confirmed"?}`。確認が要るものは実行せずに `{"confirm":{…}}` を返すので、ユーザーに聞いてから `confirmed` を付けて送り直す |
| GET | `/v1/tool-outputs/:id` | 切り詰めた結果の全文（`text/plain`）。ID は `toolResult` の `fullOutputId` |
| GET | `/v1/tool-files/:id` | 会話のファイル（道具が作ったもの、カードに付いたもの、送られた画像、道具の結果の画像）。ID は `toolResult` の `files[].id` か、送られた画像の `parts[].id`。PNG・JPEG・WebP・GIF はその場で見せ、ほかと `?download` 付きは保存になる |

Bot とエージェントの `tools` は `[{"providerId":"basic","include":["current_time"]}]` の形で、省略すると今の選択を保ちます。`include` に書いた道具だけが渡ります。

Bot だけの設定がある種類では、`tools` の中に `settings` も書けます。省略すると今の値を保ちます。種類 `command` の `settings` は次の形で、書かなかった項目は既定になります（`workDir` は自動で作成、`danger` は `ask`）。詳しくは [docs/command-execution.md](command-execution.md#4-bot-ごとの設定) を参照してください。

```json
{"workDir": "/Users/me/karakuri-work/writer", "readPaths": [], "writePaths": [], "network": false,
 "env": [{"name": "GH_TOKEN", "secret": true}, {"name": "LANG", "secret": false, "value": "C"}],
 "danger": {"push": "allow"},
 "commands": [{"prefix": ["docker", "build"], "action": "allow"}], "disabledSafe": []}
```

Bot とエージェントの `approvalJudge` は、自動判定のそのエージェントだけの設定（`{"modelId"?,"guide"?}`）で、`/v1/settings` の共通の設定に重ねます。`modelId` は、省略すると共通に合わせ、`null` ならそのエージェントと同じモデルを使います。`guide` は共通のものと両方を使います。`approvalJudge` 自体は、省略すると今の値を保ち、`null` で消します。

Bot とエージェントの `maxTurns` は、1 回の実行でモデルが応答できる回数の上限です。`0` で制限なし、`null` で既定（50 回）に戻し、省略すると今の値を保ちます。

種類 `web` の `config` は、`{"engine":"searxng","url":"..."}`・`{"engine":"brave"}`（キーは `secrets/braveApiKey`）・`{"engine":"none"}`（ページの読み取りだけ）のどれかです。

種類 `mcp-http`（作成中）の `config` は、`{"url":"...","auth":"none"}` か `{"url":"...","auth":"token","header"?}`（値は `secrets/token`）です。`header` を省略すると `Authorization: Bearer` で送ります。認証を使うときは https が必要です（localhost を除く）。

- `"auth":"oauth"`：`clientId?`・`scope?`。`clientId` は、自動で登録できないサーバーのときだけ。秘密があれば `secrets/clientSecret`。ログインの状態は、提供元の `login.state`（`none`・`ok`・`required`）で返します
- `"auth":"client"`（`client_credentials`）：`clientId` と `secrets/clientSecret` が必須。`scope?`。ログインの操作は要りません

種類 `mcp-command` の `config` は、次のどちらかです。

- `{"source":"direct","command":"npx","args"?:["-y","…"],"cwd"?:"/…","roots"?:["/…"]}`：コマンドを API で登録します。環境変数は `secrets/env` に `名前=値` を 1 行に 1 つ並べた文字列で送ります（空行と `#` で始まる行は飛ばします）。形が正しくなければ 400 で、理由に値は含めません。環境変数は暗号化して保存し、取得では返しません。`cwd` と `roots` は `/` で始まるパスです
- `{"source":"file","server":"名前"}`：`~/.karakuri/mcp.json` の `mcpServers` に書いたものから選びます。名前は `/v1/tool-kinds` の `options` で返し、ファイルの中身は返しません。`source` を省いて `server` だけを送ったときも、こちらになります

秘密の項目を持つ種類は、`PUT /v1/tool-providers/:id/secrets/:name` で形を確かめ、正しくなければ 400 を返します。

### スキル（手順書）

| メソッド | パス | 説明 |
|---|---|---|
| GET | `/v1/skills` | 置き場所（`root`）と一覧（`skills`）。`tokens` は毎回の会話に足す長さ、`error` は使えない理由、`usedBy` は選んでいる Bot の名前、`scripts` はスクリプトが付いているか、`from` は取り込み元のサーバー |
| POST | `/v1/skills` | 追加。JSON `{"name","content"}`（`content` は `SKILL.md` の全文）か、`multipart/form-data`（下の例）。同じ名前は 409 |
| GET / DELETE | `/v1/skills/:name` | 全文（`content`）・版（`revision`）・付属のファイル（`files`）／削除。選んでいる Bot があれば 409 |
| PUT | `/v1/skills/:name` | `{"content","revision"?}` で `SKILL.md` を更新。`revision` が今の版と違えば 409 |
| GET / PUT / DELETE | `/v1/skills/:name/files/<パス>` | 付属のファイルの取得・保存（中身をそのまま送る）・削除。版は `ETag`。`If-Match` を付けると、違う版なら 409 |
| PUT | `/v1/agents/:id/skills` | `{"skills":["pdf"]}` で、使うスキルだけを変える（Bot も同じ） |

Bot とエージェントの `skills` でも変えられ、省略すると今の選択を保ちます。`SKILL.md` は、先頭の `---` の間に `description` が必要です。1 ファイル 1 MB、1 つのスキルで合計 20 MB・1,000 ファイルまでです。

フォルダごと追加するときは、項目の名前を相対パスにします。`.git` や `.DS_Store` のような `.` で始まるものなどは取り込まず、`skipped` で返します。

```sh
curl -H "Authorization: Bearer $TOKEN" https://karakuri.example.com/v1/skills \
  -F name=pdf -F 'SKILL.md=@pdf/SKILL.md' -F 'scripts/read.py=@pdf/scripts/read.py'
```

### 道具の承認

| メソッド | パス | 説明 |
|---|---|---|
| GET / POST | `/v1/bots/:id/subscriptions` | リソースの見張りの一覧・追加。`{"providerId","uri","instruction","enabled"?}`。一覧の `status` は、`state`（`watching`・`connecting`・`off`）、`at`、`lostAt`、`error`。その Bot がリソースを読む道具を選んでいなければ、追加は 400 |
| PUT / DELETE | `/v1/bots/:id/subscriptions/:sub` | 変更（省略した項目は維持）・削除 |
| GET | `/v1/tool-providers/:id/resources` | 見張る候補（`uri` と `name`） |
| GET | `/v1/push` | 端末への通知。`{publicKey, devices: [{id, label, createdAt, lastError?}]}`。宛先は返さない |
| POST | `/v1/push/devices` | 受け取る端末の登録・更新。`{"target":{"kind":"web","endpoint","keys":{"p256dh","auth"}},"label"}`。画面（セッション）からだけ |
| DELETE | `/v1/push/devices/:id` | 登録を消す |
| POST | `/v1/push/devices/:id/test` | 試しに送る。`{ok, error?}` |
| POST | `/v1/notifications/seen` | `{"ids":[...]}`。画面で見た実行・承認・質問の ID。5 秒以内に届いたものは通知しない |
| GET | `/v1/questions` | 道具の途中で、答えを待っている質問（古い順）。`request.type` は `form`（`fields` に入力）・`url`（そのページで操作）・`model`（Bot のモデルを使わせるか） |
| POST | `/v1/questions/:id` | `{"action":"accept"\|"decline","values"?}`。`values` は `form` の答えで、項目の `name` ごとの値。形が合わなければ 400 で、答え直せる。もう終わっていれば 409。質問の文・結果・選択肢から選んだものは、道具の結果の `asked` に残る。入力した内容は残さない |
| GET | `/v1/approvals` | 承認待ちの呼び出し（古い順。チャットと Bot の両方）。`args` は実際に実行する内容、`summary` は AI の要約（できるまでは省略。失敗は `{"error"}`）、`remember` は登録できる候補。プラグインからの呼び出しには `source`（`{pluginId,name}`）が付く |
| POST | `/v1/approvals/:id` | `{"decision":"approve"\|"deny","note"?,"remember"?}`。`note` は拒否の理由で、Bot に伝わる。`remember` は、候補（`approve` なら `remember.allow`、`deny` なら `remember.deny`）の番号で、その Bot の設定に登録する。登録した内容は `remembered`、できなかった理由は `rememberError` で返る。`source` があるものは、Bot ではなくプラグインの設定に登録する。もう決まっているときや再起動の後は 409 |
| POST | `/v1/approvals/:id` | `{"decision":"question","text"}`。実行せずに、会話で質問する。同じ実行のほかの承認待ちも見送る。`source` があるものには使えず 409 |

`PUT /v1/tool-providers/:id` の `expose`（道具の名前の配列）で、Bot に見せる道具を絞れます。省略すると今の値を保ち、`null` ですべてに戻します。外した道具は、選んでいた Bot にも渡しません。外のサーバーの道具は、自動の取り直し（起動時など）で定義が変わっていても前のものを使い続け、名前を `changedTools` で返します。`refresh` を呼ぶと新しい定義になります。

同じく `sampling`（`ask`・`allow`・`deny`。省略時は `ask`）で、外のサーバーが道具の途中で Bot のモデルを使いたいと言ってきたときの扱いを決めます。会話の内容は渡しません。

使う前の扱いは `policies` で決めます。`PUT /v1/tool-providers/:id` ならすべての Bot に共通、Bot の `tools` の中ならその Bot だけです。省略すると今の値を保ち、`{}` で空にします。

```json
{"policies": {"act": {"action": "ask", "rules": [
  {"when": [{"arg": "domain", "op": "is", "values": ["lock"]}], "action": "deny"}]}}}
```

- `action` は `allow`（許可）/ `auto`（別の AI が判定）/ `ask`（承認が必要）/ `deny`（禁止）。決めていない道具は、宣言がなければ `auto`
- `op` は `is`（一致）か `like`（`*` を使った一致）。条件の判定の決まりと自動判定の中身は [docs/tool-approval.md](tool-approval.md) を参照
- 承認の期限は 12 時間。待っている間、その Bot は次の仕事を始めません。`POST /v1/sessions/:id/messages` を SSE なしで呼ぶと、承認が済むまで応答が返りません

### Bot・Bot の会話・中期記憶

| メソッド | パス | 説明 |
|---|---|---|
| GET / POST | `/v1/bots` | Bot の一覧・作成。`description`（ほかの Bot に見せる役割）、`messaging`（Bot 間の送受信。既定 `true`）、`notify`（端末への通知。省略時は有効。承認待ちは `false` でも通知する。チャット用エージェントにもある）、`groupId`（省略時はメイングループ）。一覧は `state: {unread, running, waiting, error?}` を含む |
| POST | `/v1/bots/abort-all` | すべての Bot の実行を止め、順番待ちも取り消す |
| GET / PUT / DELETE | `/v1/bots/:id` | 取得・更新・削除。削除すると会話・受信箱・中期記憶も消える |
| GET | `/v1/bots/:id/chat` | Bot の会話（なければ作る）。`activeRunId` と順番待ちの `pending` を含む |
| GET | `/v1/bots/:id/chat/messages?limit=&before=&through=` | 履歴 `{messages, hasMore}`。`before` はメッセージ ID（`limit` は 1〜200、既定 50）。`through` を付けると、そのメッセージの 10 件前から最新までを返す（検索の結果から飛ぶとき。`before` とは一緒に使えない） |
| POST | `/v1/bots/:id/chat/messages` | `{"text","images"?,"attachments"?,"override"?}`。`attachments` は `/v1/uploads` で先に送った画像の ID（[設計](uploads.md)）。`override`（`{"modelId"?,"thinkingLevel"?}`）でその送信だけモデル・思考レベルを上書きできる。すぐ `202` で `{inboxId, status, runId?}` を返す |
| POST | `/v1/bots/:id/chat/draft` | 入力中の下書き `{"text"}`。長期記憶を先に探しておく。応答は 204 で、結果は返さない |
| POST | `/v1/bots/:id/chat/abort` | 今の実行だけを止める。順番待ちは続けて実行される |
| POST | `/v1/bots/:id/chat/read` | 既読にする |
| POST | `/v1/messages/:id/card` | 発言に添えたカードの操作。`{action, values?, value?}` はプラグインに渡し、`{say}` は選択肢の文字をユーザーの発言として送り、その選択肢だけを閉じる（ほかにも待っている選択肢があれば、質問の引用を前に付ける）。カードにない操作は 409 |
| POST | `/v1/bots/:id/chat/reset` | 会話を最初からにする。中期記憶も外れる（設定と順番待ちは残る） |
| GET / POST | `/v1/bots/:id/memory` | 中期記憶（今やっていること）。`?status=archived` で外れたものを取得。追加は `{"text","due"?}` |
| PATCH / DELETE | `/v1/bots/:id/memory/:itemId` | 編集した項目は自動で書き換わらず、消した項目は同じ根拠から復活しない |
| POST | `/v1/bots/:id/memory/refresh` | 今すぐ更新する（`202`。結果は `/v1/events`）。実行中なら `409` |
| GET | `/v1/bots/:id/memory/revisions` | 更新の履歴。変更案と、却下した理由を含む |
| POST | `/v1/bots/:id/memory/revisions/:revisionId/restore` | その更新の前の状態に戻す |
| GET | `/v1/bots/:id/jobs`、`/v1/bots/:id/jobs/:jobId` | 裏で動かしたコマンドと、MCP サーバーで続いている処理（`remote: true`）の一覧と、出力も含む詳細。コマンドはメモリーの中だけにあり、再起動で消える |
| POST | `/v1/bots/:id/jobs/:jobId/stop` | 裏の処理を止める。MCP サーバーの処理は、止めるよう頼むだけ |

### 長期記憶

| メソッド | パス | 説明 |
|---|---|---|
| GET | `/v1/long-term-memory` | 状態（動いているか、記憶の整理のモデルがあるか、索引のやりとり・覚えている事実・取り込み待ちの数、最後の夜の整理の日、ユーザー像） |
| GET | `/v1/long-term-memory/facts` | 覚えている事実。`?state=past` で、置き換わった・期限切れ・忘れさせたもの。根拠の引用と、元の会話（`source.link`）を含む |
| PATCH | `/v1/long-term-memory/facts/:id` | 事実を直す `{"text"}`（150 字まで）。直した事実は、それより前の発言を根拠に取り込みで書き換えられない |
| POST | `/v1/long-term-memory/facts/:id/forget` | 忘れさせる。期限を付け、同じ引用からは事実を作らない |
| POST | `/v1/long-term-memory/facts/:id/restore` | 忘れさせた事実を戻す |

### 予定

| メソッド | パス | 説明 |
|---|---|---|
| GET | `/v1/schedules` | すべての Bot の予定。次に動く順。`nextRunAt`、`lastRun`、動かせない理由の `problem` を含む |
| GET / POST | `/v1/bots/:id/schedules` | その Bot の一覧・追加。`{"name","when","instruction","script"?,"enabled"?}` |
| PUT / DELETE | `/v1/bots/:id/schedules/:sid` | 変更（省略した項目は維持。`script` は `null` で外す）・削除 |
| POST | `/v1/bots/:id/schedules/:sid/run` | 今すぐ動かす（`202`）。次の時刻は変わらない |
| POST | `/v1/bots/:id/schedules/:sid/confirm` | Bot が書いた指示を確認した。`{"instruction"}` に見ていた指示を入れる。今のものと違えば 409 |
| GET | `/v1/bots/:id/schedules/:sid/runs` | 実行の記録（新しい順に 50 件まで）。スクリプトの出力と Bot の返事を含む。黙って終えた回は `outcome.silent` が `true` で、返事は、文を添えて終えたときだけある |
| POST | `/v1/schedules/preview` | `{"cron","timezone"?}` から、次の 5 回 `{"runs"}` を返す |

- `when` は `{"type":"once","at"}` か `{"type":"cron","expr","timezone"?}`。`timezone` を省くと設定のタイムゾーンに従う。5 分より短い間隔と過去の日時は 400
- `script` は `{"command","cwd"?,"timeoutSeconds"?}`。`run_command` を選んでいる Bot だけが使える。成功して、標準出力が空か最後の行が `{"wakeAgent": false}` なら、Bot は動かない

決まりの詳細は [docs/schedule.md](schedule.md) を参照してください。

### 話題ごとのチャット・SSE

| メソッド | パス | 説明 |
|---|---|---|
| GET / POST | `/v1/sessions` | 話題ごとのチャット一覧・作成（`{"title"?,"override"?}`）。相手は常にチャット用エージェント |
| GET / PATCH / DELETE | `/v1/sessions/:id` | 取得・更新（`{"title"?,"override"?,"nsfw"?}`、`override: null` で既定に戻す。`nsfw` は印の付け外しで、並び順は変えない）・削除。GET は `activeRunId` を含む |
| GET | `/v1/sessions/:id/messages` | 履歴 |
| GET | `/v1/search?q=&limit=&nsfw=` | 会話の中身を言葉で探す（チャットと Bot の会話）。`{hits: [{sessionId, kind, agentId, title, messageId, role, author?, snippet, createdAt}]}` を新しい順に返す。空白で区切った語をすべて含む発言。`limit` は 1〜100（既定 30）、`nsfw=1` で NSFW のチャットも含める（[設計](conversation-search.md)） |
| POST | `/v1/sessions/:id/messages` | `{"text","images"?,"attachments"?}`（`attachments` は Bot の方と同じ）。`Accept: text/event-stream`（または `?stream=1`）で SSE、それ以外は完了後に JSON |
| POST | `/v1/sessions/:id/draft` | 入力中の下書き `{"text"}`（Bot の方と同じ） |
| POST | `/v1/sessions/:id/abort` | 中断 |
| GET | `/v1/runs/:runId/events` | 実行イベントの SSE 再購読（終了後 5 分間はリプレイ可能） |
| GET | `/v1/events` | 全チャット共通の SSE |

### ファイルの受け取り口

設計は [docs/uploads.md](uploads.md) を参照してください。

| メソッド | パス | 説明 |
|---|---|---|
| POST | `/v1/uploads?name=&size=&plugin=` | 最初の分（4 MB 以下なら全部）を本文にそのまま入れて送る。種類は `Content-Type`。`plugin` を付けるとそのプラグインのものになる。`201` で `{id,name,mimeType,size,received,done}` |
| PUT | `/v1/uploads/:id?offset=&plugin=` | 続きを送る。`offset` は受け取り済みの大きさ。ずれていれば 409（`details.received`） |
| DELETE | `/v1/uploads/:id?plugin=` | 消す |

### 外部プラグイン

設計は [docs/plugins.md](plugins.md) を参照してください。

| メソッド | パス | 説明 |
|---|---|---|
| GET | `/v1/plugins` | 導入済みプラグインの一覧（状態・権限・登録したもの・UI・設定・エラー） |
| POST | `/v1/plugins` | 導入してその場で動かす。`multipart/form-data` の `file`（ZIP、20 MB まで）と `replace`、または JSON の `{"gitUrl","ref"?,"path"?,"replace"?}`。`path` はリポジトリの中のフォルダで、その中身だけを入れる。同じ ID があれば `replace` なしで 409 |
| PUT / DELETE | `/v1/plugins/:id` | `{"enabled"?,"denyCapabilities"?,"allowedBots"?,"toolPolicies"?,"toolJudge"?}` の変更とその場での反映（`toolPolicies` は道具の名前ごとの決まり、`toolJudge` は `{"modelId"?,"guide"?}`。この 2 つだけなら読み込み直さない）・削除（データ・秘密も消す） |
| PUT | `/v1/plugins/:id/settings` | `{"values"?,"secrets"?}` プラグイン自身の設定と秘密（`null` で削除） |
| POST | `/v1/plugins/:id/update` | Git から入れたものを最新にする（入れたときのフォルダから）。新しい版が動かなければ前の版に戻して 400 |
| GET | `/v1/plugins/:id/logs` | 直近 200 行のログ |
| ALL | `/v1/plugins/:id/api/*` | プラグイン独自の API（ログイン必須） |
| ALL | `/webhooks/plugins/:id/*` | プラグイン独自の公開 API（ログイン不要。本文の上限あり） |
| GET | `/plugin-ui/:id/*` | プラグインの画面のファイル（ログイン必須、sandbox の CSP 付き） |

## SSE と実行の独立性

実行は HTTP 接続から独立しています。SSE が途中で切れても実行は最後まで走り、結果は DB に保存されます。同じセッションで同時に実行できるのは 1 本までで、チャット（`/v1/sessions`）の 2 本目は `409`（`busy`）になります。

- 実行イベント（`/v1/sessions/:id/messages`・`/v1/runs/:runId/events`）：
  `run.started` / `message.injected` / `message.started` / `text.delta` / `thinking.delta` / `tool.started` / `tool.updated` / `tool.completed` / `approval.requested` / `approval.updated`（要約が付いた） / `approval.resolved` / `question.asked` / `question.resolved`（答えは含まない。結果は `tool.completed` の `asked` に付く） / `message.completed` / `context.compacting` / `context.compacted`（チャットだけ。`startMessageId` と `summary` が付く。要約できなかったときは付かない） / `run.completed` / `run.failed`
- 全チャット共通の SSE（`GET /v1/events`）：
  データ形式は `{agentId, sessionId?, event}` です。上記の実行イベントに加えて `inbox.updated` / `bot.state` / `message.posted` / `message.updated` / `message.removed` / `chat.reset` / `memory.updating` / `memory.updated` / `memory.failed` が流れます。リプレイしないため、`ready` を受け取ってから `/v1/bots/:id/chat` や `/v1/bots` を読み直し、`activeRunId` があれば `/v1/runs/:runId/events` で追いつきます。

## チャットと Bot の違い

| | チャット（`/v1/sessions`） | Bot（`/v1/bots`） |
|---|---|---|
| エージェント | 1 体で固定 | 何体でも |
| 会話 | 話題ごとに何本でも | Bot ごとに 1 本を続ける |
| 実行中の送信 | 409 `busy` | 受け付ける |
| モデルの一時変更 | セッション単位で保存（新規は既定） | 送信単位（画面を離れると既定に戻る） |
| ほかとのやりとり | なし | `message_agent` ツールで Bot 同士 |

### Bot の実行と Bot 間メッセージ

- Bot に届いたメッセージは受信箱（`inbox`）に保存してから順に実行します。ユーザーのメッセージを優先します
- 送信時の `status` は `started`（実行を開始）/ `steering`（実行中の会話に追加。入ると `message.injected`）/ `queued`（順番待ち）のいずれかです。`steering` でも、会話に入る前に実行が終われば次の実行に回ります
- `message_agent` は非同期です。相手の最終回答が送信元の会話に届き、送信元がもう一度動きます。やりとりできるのは同じグループで `messaging` が有効な Bot 同士だけで、互いの履歴は見えません。`files` に会話の画像の ID を入れると、画像も 4 枚まで渡せます（相手のモデルが画像を読めるときだけ）。返信は文字だけです
- 1 つのユーザーメッセージから生まれる Bot 間のメッセージは、返信も含めて 20 件までです。同じ相手への同じ依頼は断り、返信への自動返信はしません
- 予定・購読・プラグインの知らせで動いた Bot は、最後の返事を `[SILENT]` だけにすると黙って終わります。そのメッセージは `meta.silent` が `true` で、新着と通知の対象になりません。文の後の最後の行に `[SILENT]` があれば、合図だけを消し、`meta.quiet` を `true` にして文を会話に残します（[docs/schedule.md](schedule.md#知らせることがないとき)）
- サーバーの再起動で中断した実行は、やり直さずに失敗として送信元に伝えます。順番待ちのものは起動時に再開します
- モデルに渡すのは、直近 10〜20 やりとりと中期記憶だけです。履歴は DB にすべて残ります。更新は返信の後に裏で行い、`memory.updating` / `memory.updated` / `memory.failed` を `/v1/events` に流します（設計の詳細は [docs/bot-memory.md](bot-memory.md)、画面やグループの仕様は [docs/bot-ui.md](bot-ui.md) を参照）
- `/v1/sessions` のチャットは切り詰めず、すべて渡します。モデル本来のコンテキスト長に入らなくなりそうなときだけ、古い部分を要約に置き換えます（実行の途中でも）。境目と要約はセッションの `context`（`startMessageId`・`trimmedAt`・`summary`）に入ります（詳細は [docs/chat-compaction.md](chat-compaction.md)）

## モデルに渡すメッセージと思考

- メッセージは、送信者と受信日時を付けて `<message from="user" at="…">…</message>` の形でモデルに渡します。DB と API に保存・返却する本文はそのままです
- OpenAI 互換サーバーのモデルでは、`thinking.control` で思考の切り替え方を指定します（`effort` / `toggle` / `template`）。omlx では `discover` で自動で入ります。ほかのサーバーで不明な場合は `detect-thinking` で判定できます
- 思考の深さはエージェントの `thinkingLevel`（`off` / `minimal` / `low` / `medium` / `high` / `xhigh`）で指定します。モデルにない深さは、近いものに置き換わります
- `discover` は、どのプロバイダーでも API から一覧を取ります。API が返さない項目（料金など）は、登録済みの値、`pi-ai` の組み込みカタログ、既定値の順に補います。コンテキスト長が分からず既定値を入れた候補には `contextGuessed: true` が付きます。画像・音声・埋め込みなど、会話に使えないモデルは除きます
- API から取れないときは、組み込みカタログの一覧を返し、`warning` に理由を入れます。カタログにないプロバイダーではエラーになります。一覧の API を使えないのは `google-vertex` と `openai-codex` です。`amazon-bedrock` は Bedrock の API キーが必要で、IAM の鍵では取れません。`azure-openai-responses` は、デプロイ済みのものではなく、リソースで使えるモデルを返します
- Claude 4.7 以降には、思考の深さを `effort` で送ります（`adaptive`）。`temperature` は受け付けないので送りません。思考を止められないモデル（Opus 5.5、Sonnet 5.5、Fable など）では `off` を選べません（画面にも出しません）。保存済みの `off` は `minimal` に寄せ、いちばん浅い `low` で送ります
- `discover` の `register` は、プロバイダーが返した項目（omlx ならコンテキスト長・最大出力・画像対応・思考の深さ）をすべて上書きします。**手動で変更した値も上書きされます。** 返ってこない項目（料金など）は現在値を残します。起動時の自動登録は新しいモデルを足すだけで、登録済みのモデルは変更しません
- 道具の結果は、1 件につき 8,000 トークンかコンテキスト長の 1 割の小さい方まで、1 回の実行の合計で 4 割までに切り詰めます。道具は 120 秒で打ち切ります（詳細は [docs/tools.md](tools.md)）
- 同じツール呼び出しが 3 回失敗するか、応答がエージェントの上限（`maxTurns`。既定 50 回）に達した実行は止めて `run.failed` にします。自動判定の拒否が続けて 3 回か合計 20 回になったときも同じです
