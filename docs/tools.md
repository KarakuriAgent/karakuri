# 設計：道具（ツール）

状態：実装済み。2026-12-16。omlx の実機では `current_time` の呼び出しを確認済み（切り詰めと失敗の表示は、自動テストと模擬モデルで確認）。対象は [#1](https://github.com/KarakuriAgent/karakuri/issues/1)

## 1. 目的と範囲

Bot ごとに使う道具を選べるようにし、動いた様子を会話で確かめられるようにする。#3〜#8 などの道具は、ここで作る土台に種類を 1 つ足すだけで載るようにする。

| | 今回作る | 今回は作らない |
|---|---|---|
| 提供元 | 登録・一覧・編集・削除、秘密の値の保管、道具の一覧の取得 | MCP（#7）、Home Assistant（#8）などの中身 |
| 選択 | Bot（とチャット用エージェント）ごとに、道具を 1 つずつ選ぶ | Bot ごとの細かい設定（作業フォルダなど。#3・#13） |
| 実行 | 制限時間、中断、結果の切り詰め | 承認と禁止（#2）、裏で動かし続ける処理（#3） |
| 表示 | 実行中・結果・失敗 | 承認待ち（#2） |

動作の確認用に、害のない組み込みの道具 `current_time`（指定したタイムゾーンの現在時刻）を 1 つだけ入れる。これは**システムの道具**（`system`。macOS では `command` も）とし、サーバーの起動時に必ず登録する。削除はできず（409）、無効にはできる。Bot に使わせるかどうかは、ユーザーが選ぶ。

選択肢つきの質問 `ask_choice` もシステムの道具。

- 呼んだ応答に、質問と選択肢のカードを付ける（`ToolResult.choices` を core が `meta.card` にする）。モデルを続けて呼ばず、番を終える
- 答えはふつうのユーザーの発言として届く。待っている間は実行が残らないので、サーバーを再起動しても答えられる。MCP の質問（[docs/mcp.md](mcp.md)）は、道具の途中で答えを待つので別のもの
- 押さずに書いて答えてもよい。書いた発言が届くと、待っている選択肢をすべて閉じ、選択肢と同じ文字なら選んだ印を付ける。**押したときは、押したものだけを閉じる**
- 1 回の実行で 1 つ、選べるのも 1 つ。話題ごとのチャット・音声通話・ほかの Bot からの依頼・外部チャットでは、ボタンを押す人がいないか見えないので断り、文章で聞かせる

リアクション `react` もシステムの道具。ユーザーの発言に絵文字を付け外しする。

- 対象は、省けばユーザーの最後の発言。前の発言は、含まれる文字（`quote`）で選ぶ。モデルに発言の ID を見せないため
- `finish: true` なら、返信を書かずにリアクションだけで番を終える（`ToolResult.endTurn`）。ユーザーの発言に答えるときだけ使える。新着と通知は、普段の返信と同じ
- 絵文字は発言の `meta.reactions` に持ち、Web とモバイルの吹き出しの角に出す。モデルに渡す発言の文字列は変えないので、キャッシュは壊れない
- 話題ごとのチャット・音声通話・ほかの Bot からの依頼・外部チャットでは断る。ユーザーから Bot の発言に付ける口はまだない

現在時刻をシステムプロンプトには書かない。毎回変わり、そこから後ろのキャッシュがすべて無効になるため。普段の「今」は、すでに各メッセージに付いている受信日時（`at`）で足りる。`current_time` が要るのは、長い実行の途中で今の時刻を知りたいときと、ほかの地域の時刻を知りたいときだけ。

## 2. 決めたこと

- **種類と提供元を分ける。** 種類（`ToolDriver`）はコードで用意するもの、提供元（`ToolProviderConfig`）はユーザーが登録するもの。MCP のように、1 つの種類から複数の提供元を作れる
- **道具の一覧は DB に保存し、実行のたびに問い合わせない。** 提供元が落ちていても Bot は止まらず、返信も遅くならない。渡す定義が変わらないので、プロンプトキャッシュも保たれる。落ちている道具を呼んだときは、普通の失敗としてモデルと会話の両方に伝わる
- **選んだ道具だけを渡す。** 提供元に後から増えた道具は、ユーザーが選ぶまで使えない
- **切り詰めは 1 か所（core）で行う。** 道具ごとの実装に任せない。モデルには切り詰めたものだけを渡し、全文は画面で読むために別に保存する
- 呼び出しと結果は、会話では 1 枚のカードにまとめる

## 3. データ

```ts
/** ユーザーが登録する提供元 */
interface ToolProviderConfig {
  id: string;                        // ^[a-z0-9][a-z0-9-]{0,23}$。作成後は変えられない
  kind: string;                      // ToolDriver.kind。作成後は変えられない
  name: string;
  enabled: boolean;                  // false なら、どの Bot にも渡さない（選択は残る）
  config: Record<string, unknown>;   // 秘密でない設定。形は種類ごとに検査する
  secrets: string[];                 // 保存済みの秘密の名前だけ。値は SecretStore
  tools: ToolDefinition[];           // 最後に取得できた一覧
  check?: { at: string; error?: string };  // 最後に取得を試した結果
}

interface ToolDefinition { name: string; label?: string; description: string; inputSchema: JSONSchema }  // 使う前の扱い（defaultAction）は docs/tool-approval.md

/** AgentProfile.tools。今の include? / exclude? から変える */
interface ToolBinding { providerId: string; include: string[] }  // 提供元での元の名前
```

- 秘密の値は `SecretStore` の `tool:<提供元 ID>:<名前>` に置く。API では返さない。提供元を消すと、`secrets` にあるものをすべて消す
- `exclude` と「`include` を省略したら全部」は廃止する。増えた道具が勝手に使えるようになるため
- `AgentInput.tools` は、省略したら今の値を保つ。今は省略すると空になり、API から名前だけ変えたときに選択が消えてしまう
- 切り詰めた結果の全文は `tool_outputs(id, session_id, text, created_at)` に置き、`toolResult` の `Part` に `fullOutputId?: string` を足して結び付ける
- 移行 5：`tool_providers(id, doc)` と `tool_outputs` を足す。`agents` の `tools` は空に戻す（登録できる提供元がこれまでなかったので、使える設定は存在しない）

## 4. ポート

今の `ToolProvider` を `ToolDriver` に置き換える。`ContainerOverrides.toolProviders` も `toolDrivers` に変える。

```ts
interface ToolDriver {
  kind: string;                      // "basic" | "mcp" | ...
  label: string;
  description: string;
  multiple: boolean;                 // 複数の提供元を登録できるか
  system?: boolean;                  // システムの道具。起動時に登録し、削除できない
  fields: ToolField[];               // 設定画面の入力欄
  /** 正しくなければ KarakuriError("invalid") を投げる */
  parseConfig(raw: unknown): Record<string, unknown>;
  checkSecret?(name: string, value: string): void;  // 秘密の値の形を保存の前に確かめる。理由に値を含めない
  /** 道具の一覧を得る。接続の確認も兼ねる */
  discover(p: ToolProviderRuntime, signal: AbortSignal): Promise<ToolDefinition[]>;
  execute(p: ToolProviderRuntime, tool: string, args: unknown, ctx: ToolContext & { agentId: string }): Promise<ToolResult>;
  timeoutMs?: number;                // 既定は 120 秒
  /** 設定の変更（無効化を含む）・削除・サーバー停止のとき。つないだままのものを閉じる */
  close?(providerId: string): Promise<void>;
}

interface ToolProviderRuntime { id: string; config: Record<string, unknown>; secret(name: string): Promise<string | undefined> }
interface ToolField { name: string; label: string; type: "text" | "url" | "number" | "boolean" | "secret" | "select" | "list"; multiline?: boolean; required?: boolean; hint?: string; options?: { value: string; label: string }[]; when?: { field: string; value: string } }  // select と when は #5 で追加。list（文字列の配列、画面では 1 行に 1 つ）と multiline（secret を複数行で入力）は MCP（コマンド）の登録のために追加
```

`ToolSpec` に `origin?: { providerId: string; tool: string }` を足す。#2 で、道具ごとの許可を判定するために使う。

### モデルに見せる名前

プロバイダーの制限（英数字と `_` `-`、64 文字まで）に収め、提供元どうしで重ならないようにする。

- `multiple: false` の種類：元の名前のまま（`current_time`）
- `multiple: true` の種類：`<提供元 ID>__<道具名>`（`freee__list_deals`）。使えない文字は `_` にする。文字を変えたときと 64 文字を超えるときは、末尾を元の名前のハッシュ 8 文字にする
- 名前は、ほかに何を選んでいるかで変えない。変わると、会話に残っている過去の呼び出しと食い違う
- 名前が重なったら、先にあるもの（`message_agent` など）を優先し、後の方は渡さない

## 5. 動き

### 一覧の取得

`ToolService`（新規、core）が受け持つ。取得するのは次の 2 つのときだけ。

1. 「更新」を押したとき（画面では、登録と編集の保存後に自動で呼ぶ）
2. サーバーの起動時（裏で、すべての有効な提供元）

制限時間は 15 秒。失敗したら `check.error` だけを書き、前の `tools` は残す。

### 実行の組み立て（`AgentSpecBuilder`）

1. `agent.tools` から、有効な提供元の、保存済みの一覧にある道具だけを集める
2. 提供元や道具が見つからなければ、**飛ばしてログに残す**。今は例外になり、Bot がまったく返事をしなくなる
3. モデルに見せる名前の順に並べる。選んだ順でキャッシュが無効にならないようにするため
4. 1 つずつ、次の「包み」をかける

道具の選択を変えると、次の 1 回だけキャッシュが効かない。記憶の更新は、今までどおり返信と同じ定義を渡し、実行は断る。

### 包み（`tool-runner.ts`、新規）

`message_agent` も含めて、すべての道具を通す。

- 呼ばれた時点の提供元の設定を読み直す。無効化・削除されていたら「この道具は今は使えません」と返す
- 制限時間と中断を、道具の実装が無視しても守る。時間切れは「120 秒以内に終わりませんでした。処理は続いている可能性があります」と返す（やり直しによる二重実行を防ぐため）
- 例外は `isError: true` の結果に変える。実行全体は止めない
- 途中経過（`onUpdate`）は、末尾 2,000 文字だけを 1 秒に 1 回まで流す。`RunChannel` が再接続用に全イベントを保持するため
- `details` を捨てる。今は `native` に入って DB に残り、誰も使わない
- 結果を切り詰める

同じ呼び出しが 3 回失敗したら止める、などの今の `loopGuard` はそのまま使う。

## 6. 長い結果の切り詰め

会話の切り詰めは実行と実行の間にしか行われない。そのため 1 件ずつの上限に加えて、**1 回の実行で読める総量**も抑える。ローカルのモデルは 32,768 トークンを基準にするので、上限がないと数回の呼び出しであふれる。

`window` は、Bot では `planContext` と同じ値（手元のモデルなら最大 32,768）、チャットではモデル本来のコンテキスト長（チャットは実行の途中でも compact するため。[chat-compaction.md](chat-compaction.md)）。数え方は `estimateTokens`。

| | 上限 | 手元のモデル | 20 万トークンのモデル |
|---|---|---|---|
| 1 件 | `min(8,000, window × 0.1)` | 約 3,300 | 8,000 |
| 1 回の実行の合計 | `window × 0.4` | 約 13,000 | 80,000 |

- 合計の残りが 1 件の上限より少なければ、残りに合わせる。ただし 500 は必ず渡す
- 前を 7 割、後ろを 3 割残す（エラーは末尾に出ることが多い）。できるだけ行の境目で切る
- 間に `[… 省略：全 48,210 文字のうち 9,800 文字だけを表示。続きが必要なら、範囲や条件を絞って呼び直してください …]` を入れる
- 画像は 1 枚 1,500 トークンと数え、入らないものは外して、その旨を書く
- 失敗の文面にも同じ上限をかける
- 会話の履歴とモデルに渡すものは、切り詰めた後の同じ内容

### 全文の保存

- 切り詰めたときだけ、元のテキストを `tool_outputs` に保存する。短い結果は履歴にそのまま入っているので、二重には持たない
- 保存は 1 件 100 万文字まで。超えた分は捨て、末尾にその旨を書く。外した画像は保存しない
- 包みが保存して ID を控え、`RunExecutor` が結果のメッセージを保存するときに `fullOutputId` を付ける。失敗の結果はエンジンを通ると付加情報が落ちるので、エンジン経由では渡さない。`native` にも入れないので、モデルには見えない
- 保存に失敗しても実行は続ける（全文へのボタンが出ないだけ）
- 会話のメッセージを消すとき（`deleteBySession`）に、同じトランザクションで消す

### 残る限界

それでも、500 ずつ何十回も呼べばあふれる。その場合は今と同じく、モデルのエラーとして `run.failed` になる。

## 7. API

| メソッド | パス | |
|---|---|---|
| GET | `/v1/tool-kinds` | 登録できる種類（`kind, label, description, multiple, fields`） |
| GET / POST | `/v1/tool-providers` | 一覧・登録（`{id, kind, name, enabled?, config?}`）。`multiple: false` の 2 つ目は 409 |
| GET / PUT / DELETE | `/v1/tool-providers/:id` | 取得・更新・削除。使っている Bot があれば削除は 409（名前を返す） |
| PUT / DELETE | `/v1/tool-providers/:id/secrets/:name` | `{"value":"..."}` を暗号化して保存・削除。`fields` にない名前は 400 |
| GET | `/v1/tool-outputs/:id` | 切り詰めた結果の全文（`text/plain`） |
| POST | `/v1/tool-providers/:id/refresh` | 一覧を取り直す。つながらなくても 200 で、`check.error` に理由が入る |

- 応答の `tools` には、`callName`（モデルに見せる名前）と `tokens`（定義の長さの見積もり）を足す
- `PUT /v1/bots/:id` と `/v1/agents/:id` の `tools`：登録のない提供元と、同じ提供元の重複は 400。道具の名前は確かめない（提供元から一時的に消えた道具を選んだままでも、保存できるように）
- イベントは、`tool.updated` の `partial` と `tool.completed` の `result` の型を `unknown` から `{ content: Part[] }` に決める

## 8. 画面

### 設定の「道具」タブ（新規）

- 提供元ごとにカードを並べる：名前、種類、有効・無効、道具の数、最後の確認の結果（失敗なら理由）。押すと道具の一覧と説明を開く
- 「追加」→ 種類を選ぶ → `fields` から作ったフォーム → 保存すると、秘密の保存と一覧の取得まで続けて行う
- 秘密の欄は値を表示せず、「保存済み」と「変更」だけを出す

### Bot の編集画面

「ツールとスキルは今後のバージョンで…」の枠のうち、道具の部分を置き換える（スキルは #4 まで残す）。

```
道具                         3 個 · 説明に約 420 トークン
▾ 基本の道具          1/1   [すべて選ぶ]
   ☑ 現在時刻      指定した場所の現在時刻を調べる
▸ freee              2/18
▾ 家の機器            0/4   無効になっています
```

- 「すべて選ぶ」は、今ある道具を 1 つずつ選ぶだけ
- 選んであるのに一覧にない道具は「見つかりません」と出し、外せるようにする
- 提供元がなければ、設定の「道具」タブへのリンクを出す
- トークン数を出すのは、手元のモデルでは道具の説明だけでも重くなるため

### 会話

1 回の呼び出しを 1 枚のカードにし、`AssistantMessage` の中に置く。今は呼び出しと結果が別の行になり、実行中は下書きの下にも重ねて出る。

| 状態 | 見た目 | 条件 |
|---|---|---|
| 実行中 | 回る印。途中経過があれば開いて読める | 実行中で、まだ結果がない |
| 成功 | チェック | `isError: false` |
| 失敗 | 赤い印と、理由の 1 行目 | `isError: true` |
| 結果なし | 灰色で「結果がありません」 | 実行が終わっているのに結果がない（中断・サーバーの再起動） |

- 閉じているときは、道具の表示名と、引数の要点を 1 行（最初の文字列の引数）。開くと引数の全体と結果（画像も）
- 切り詰めた結果には「全文を表示」を出し、押したときに読み込む。モデルが読んだのは切り詰めた方だと分かるよう、「モデルには一部だけを渡しました」と添える
- 表示名は `callName` から引く。提供元が消えていれば `callName` をそのまま出す
- 結果は、**それより前で一番近い、同じ `callId` を持つ呼び出し**に付ける。サーバーによっては `callId` が応答ごとに使い回されるので、会話全体で 1 つの対応表にはしない
- 実行中の状態は、最後の応答にだけ付ける。次の `message.started` で消す
- 履歴の読み込みの境目で呼び出しが見えないときは、結果だけのカードを出す。前のページを読めば 1 枚にまとまる
- `message_agent` は、今の「〜に依頼」カードのまま

## 9. 後の Issue とのつなぎ

| Issue | 使うところ |
|---|---|
| #2 承認と禁止 | 包み（`ToolRunner`）と `ToolSpec.origin`。待っている時間は、道具の制限時間に含まれない。設計は [docs/tool-approval.md](tool-approval.md) |
| コマンド・ファイル | `ToolBinding.settings`（Bot ごとの設定）。どちらも実装済み。設計は [docs/command-execution.md](command-execution.md) と [docs/file-tools.md](file-tools.md) |
| #5 Web 検索 | 種類 `web`。結果の中の指示に従わせない対策も含む。設計は [docs/web-tools.md](web-tools.md) |
| #24 画像の生成 | 種類 `image`。道具が作ったファイル（`ToolResult.files`）を、履歴とは別に保存して会話に出す。設計は [docs/image-generation.md](image-generation.md) |
| #7 MCP | `ToolDriver` を 1 つ足す。`close` で接続を閉じる。OAuth のトークンも `tool:<ID>:` に置く。設計は [docs/mcp.md](mcp.md) |

道具の結果は、中期記憶の根拠には使われない（`memory-rules.ts` が `role: "tool"` を除いている）。この動きは変えない。

## 10. 作る順番

1. core：型、`ToolDriver`、`ToolService`、包みと切り詰め、`AgentSpecBuilder`。SQLite の移行 5 とインメモリ実装
2. server：API、`basic` の種類と `current_time`（`packages/tools-basic`）、`container.ts` での組み立て
3. 画面：「道具」タブ、Bot の編集画面
4. 画面：会話のカード
5. omlx の実機と、PC・スマホの幅で確認。README、`docs/api.md`、`docs/architecture.md` を更新

テストで確かめること：

- 提供元が落ちている・無効・削除済みでも、Bot が返事をする
- 選んでいない道具と、後から増えた道具は渡らない
- `tools` を省略した PUT で、選択が消えない
- 秘密の値が API の応答に出ない。提供元を消すと秘密も消える
- 中断を無視する道具でも、制限時間と中断で実行が終わる
- 1 件の上限、合計の上限、サロゲートペアの途中で切らないこと
- 切り詰めた結果の全文を読めて、モデルに渡す内容には入らない。会話を消すと全文も消える
- 返信と記憶の更新で、道具の定義が完全に一致する
- 同じ `callId` が使い回されても、結果が正しいカードに付く
