# 設計：画像の生成

状態：実装済み。2026-12-17。対象は [#24](https://github.com/KarakuriAgent/karakuri/issues/24)。土台は [docs/tools.md](tools.md)

確認できた範囲は次のとおり。agy（ACP）は、本物の CLI で画像ができるところまで確認した（1 枚 26〜30 秒）。動いている karakuri でも、Bot が作った画像が会話に出るところまで確認した。codex は、登録時の確認で Free プランを断るところまで確認した（手元が Free プランのため、画像を作るところは未確認）。codex の出力の形（`ImageGenerationItem` の `saved_path`）は、CLI 本体の中身と同梱の `imagegen` スキルの説明から決めた。Gemini と OpenAI は公式ドキュメントの形に合わせ、模擬サーバーで確認した（本物の API は未確認）。

## 決めたこと

- **種類は `image` の 1 つにし、提供元はその中で選ぶ。** `multiple: true` なので、提供元ごとに登録し、Bot ごとにどれを使うかを選べる（道具の名前は `<提供元 ID>__generate_image`）
- **画像はモデルに渡さず、ユーザーの画面にだけ出す。** 画像を読めないモデルもあり、読めても 1 枚で約 1,500 トークンかかって、会話の先頭側のキャッシュも効かなくなるため。モデルには「作った」ことと ID だけを返す
- **画像は会話の履歴に入れず、別の表に置く。** Bot の会話は終わらないので、1 枚 0.3〜2 MB の画像を履歴に入れると、読み込みのたびに重くなる
- **CLI の返事の文はモデルに渡さない。** 中のエージェントが何かを読んで書いても、Bot には届かない。失敗したときだけ、末尾 500 文字を理由として返す

## 道具

| 名前 | 引数 | 使う前の扱いの既定 |
|---|---|---|
| `generate_image` | `prompt`（4,000 文字まで）、`aspect?`（`1:1` `3:2` `2:3` `4:3` `3:4` `16:9` `9:16`。既定は `1:1`）、`references?`（この会話にある画像の ID。4 個まで） | 許可 |

`references` を付けると、その画像を元に作る。使えるのは、前に作った画像（結果の「（ID: file_…）」）、送られた画像（`<attachment>` の `id`）、道具の結果に含まれる画像（「[画像の ID: file_…]」）。種類は PNG・JPEG・WebP・GIF。ほかの会話の画像は読めない（`ToolContext.file` が会話で絞る）。

制限時間は 300 秒。CLI は 1 枚に 30 秒ほどかかり、混んでいるとさらに延びるため。

## 提供元（`packages/tools-image/src`）

| | 使う枠 | 設定 | 登録時と起動時の確認 |
|---|---|---|---|
| Antigravity CLI（`agy.ts`） | Google アカウント | コマンド、モデル（任意） | `agy acp` を起動し、`initialize` に応えるか |
| Codex CLI（`codex.ts`） | ChatGPT の Plus 以上 | コマンド、モデル（任意） | `codex login status` で ChatGPT でのログインか。`auth.json` のプランが Free なら断る |
| Gemini API（`gemini.ts`） | 従量課金（画像に無料枠なし） | API キー、モデル（既定 `gemini-nano-banana-3`） | モデルの情報を読む（料金はかからない） |
| OpenAI API（`openai.ts`） | 従量課金 | API キー、モデル（既定 `gpt-image-2`） | モデルの情報を読む（料金はかからない） |

CLI の「モデル」は、画像を作る道具を呼ぶ側のモデルで、画像のモデルそのものではない。

### Antigravity CLI（ACP）

`agy -p` でも画像は作れるが、ACP を使う。中のエージェントはシェルやブラウザの道具も持っていて、ACP なら許可の求め（`session/request_permission`）をすべて断れるため。ファイルと端末の機能もクライアント側で貸さない（`clientCapabilities` は空）。

1. 空の一時フォルダを作業場所にして `agy acp --sandbox` を起動する
2. `initialize` → `session/new` →（モデルを指定していれば `session/set_model`）→ `session/prompt`。元にする画像は ACP の `image` ブロックで渡す
3. 画像は `~/.gemini/antigravity-cli/brain/<sessionId>/` に置かれる。そのフォルダに新しくできた画像と、返事に書かれたパスのうち、そのフォルダの中のものだけを読む
4. 終わったら、プロセスと一時フォルダを消す。中断したら `session/cancel` を送って止める

### Codex CLI

`codex exec --json --skip-git-repo-check --sandbox read-only --enable image_generation -C <一時フォルダ> [-m モデル] - [-i 元の画像…]` で動かし、指示は標準入力から渡す（`-i` は後ろの値をすべて取るので、最後に置く）。

- 画像のパスは、JSON のイベントのどこかにある `saved_path`（`savedPath`）から取る。`$CODEX_HOME/generated_images` の中のものだけを読む
- 見つからなければ、`generated_images` の下で、名前に会話の ID（`thread.started` の `thread_id`）を含むパスに新しくできた画像を探す
- 「画像の道具がない」という返事は、プランが足りないと伝える

### Gemini API

`POST /v1beta/interactions`（`Api-Revision: 2026-05-20`）。`input` に文と元の画像を、`response_format` に `{ type: "image", aspect_ratio }` を入れる。画像は `steps[]` のうち `type: "model_output"` の `content[]` にある `type: "image"` の `data`。画像が返らなければ、一緒に返った文を理由として伝える。

### OpenAI API

元の画像がなければ `POST /v1/images/generations`（JSON）、あれば `POST /v1/images/edits`（multipart、`image[]`）。大きさは、どのモデルでも使える `1024x1024` / `1536x1024` / `1024x1536` に寄せる。画像は `data[0].b64_json`。`revised_prompt` があれば、モデルに伝える。

## 道具が作ったファイル（core）

画像に限らず、道具がユーザーに見せるファイルを返せるようにした。

- `ToolResult.files`（`{ name, mimeType, data }[]`）。包み（`ToolRunner`）が `tool_files` に保存し、モデルへの結果には「[a.png をユーザーに見せました（ID: file_…）]」だけを足す
- 1 回の呼び出しで 4 個まで、1 個 20 MB まで。超えた分と、保存に失敗した分は、その旨だけを書く
- 保存した ID は `ToolResultMeta.files` から `toolResult` の `files`（`{ id, name, mimeType }[]`）に付く。モデルには渡らない
- 中身はどの道具でも `ToolContext.file(id)` で読める。同じ会話のものだけ
- 送られた画像と、道具の結果に含まれる画像（MCP のスクリーンショット、`read_file` で開いた画像など）も `tool_files` に写しを置き、同じ口で読めるようにする。会話の履歴の画像はそのまま残すので、その分だけ DB は大きくなる
- 道具の結果の画像は 1 回の呼び出しで 4 枚まで。長さの上限で省かれた画像にも ID を付ける。失敗した結果と、裏で続いた処理の結果の画像には付けない
- 移行 12：`tool_files(id, session_id, name, mime_type, data BLOB, created_at)`。会話を消すとき（`deleteBySession`）に、同じトランザクションで消す
- `GET /v1/tool-files/:id` で配る。PNG・JPEG・WebP・GIF だけをその場で見せ、ほかは保存させる（SVG などで、karakuri の中でスクリプトが動かないように）。`?download` を付けると保存になる

## 画面

- 会話では、道具のカードのすぐ下に画像を出す。押すと元の大きさで開き、右上のボタンで保存できる
- 設定の「道具」で「画像の生成」を追加し、提供元を選ぶ。項目は提供元ごとに切り替わる
