# 設計：コマンド実行

状態：実装済み。2026-12-16。対象は [#3](https://github.com/KarakuriAgent/karakuri/issues/3)。土台は [docs/tools.md](tools.md) と [docs/tool-approval.md](tool-approval.md)

[MXC](https://github.com/microsoft/mxc) 1.2.0 の囲いは、実機（macOS 27.2、Node.js 26）で確かめた。結果は [10 章](#10-実機で確かめたこと)。

## 1. 目的と範囲

Bot がこの Mac でコマンドを実行できるようにする。モデルが何を実行しても、触れる場所は Bot ごとに決めた範囲に収まるようにする。

| | 今回作る | 今回は作らない |
|---|---|---|
| 実行 | シェルのコマンド、制限時間、中断、途中経過 | 対話式の入力（PTY） |
| 裏での実行 | 開始・確認・停止（Bot からも画面からも） | 再起動をまたぐ継続、終わったときに Bot を起こすこと |
| 囲い | 読み書きできるフォルダ、ネットのオン・オフ | 接続先ドメインの制限、USB などの機器、VM |
| 承認 | 危険なコマンドを見つけて承認に回す | コマンドの意味の完全な解析 |
| 対応 OS | macOS | Linux、Windows |

画面の操作（#28）は、囲いの外に影響するので別の道具にする。

## 2. 決めたこと

- **守りの本命は OS の囲い、コマンドの判定は補助。** `rm` を止めても Python から消せるので、文字を見る判定では守りきれない。囲いは子プロセスにも効く
- **囲いには MXC（`@microsoft/mxc-sdk`）を使い、版を固定する。** 中身は macOS の Seatbelt。ルールの生成に加え、制限時間と子プロセスの片付けを持つ。読み取りも既定で拒否する
- **MXC は `CommandSandbox` の後ろに隠す。** 自作のルールや VM に替えても、道具の側は変わらない
- **囲えないときは実行しない。** 囲いなしで動かす設定も作らない
- **ネットは既定でオフ。** 調べものは `web_search` と `web_fetch` でできる
- **localhost へは、ネットがオンでもつながせない。** karakuri の API と、手元のほかのサーバーを守る
- **macOS ではシステムの道具にする。** 登録のときに決めることがないので、起動時に自動で登録する。使えるのは、ユーザーが Bot ごとに選んでから。設定の「道具」で無効にもできる

## 3. 道具

種類は `command`（`packages/tools-command`）。macOS では起動時に自動で登録する。

| 名前 | 引数 | 使う前の扱いの既定 |
|---|---|---|
| `run_command` | `command`、`cwd?`、`timeout_seconds?`（既定 120、最大 600）、`background?` | 自動 |
| `command_output` | `job_id?`（省略すると一覧） | 許可 |
| `command_stop` | `job_id` | 許可 |

- `cwd` は作業フォルダからの相対。省略すると作業フォルダ。触れない場所なら実行前にエラーにする
- 結果には、出力と、最後に終了コード・かかった時間を入れる。終了コードが 0 以外でも道具の失敗（`isError`）にはしない。`grep` の「見つからない」も 1 を返すため
- stdout と stderr は、届いた順に 1 つにまとめる。メモリーに残すのは先頭 20 万字と末尾 79 万字まで（合わせて、保存できる全文の上限 100 万字に収める）
- Bot には、使えるフォルダ・ネットの有無・渡している環境変数の名前を、`run_command` の説明の後ろに足して伝える（`ToolDriver.binding.describe`）。値は伝えない。道具の使い方なので、システムプロンプトには足さない
- `ToolDriver.timeoutMs` は 630 秒にし、実際の制限時間は道具の側で守る

## 4. Bot ごとの設定

`ToolBinding` に `settings` を足す。形は `ToolDriver.binding.parse` で検査する。#13（ファイルの読み書き）でも同じ仕組みを使う。

```ts
interface CommandSettings {
  workDir: string;                           // 読み書きできる。既定は ~/karakuri-work/<Bot の ID>
  readPaths: string[];                       // 読むだけ
  writePaths: string[];                      // 作業フォルダのほかに書ける場所
  network: boolean;                          // 既定は false
  env: { name: string; secret: boolean; value?: string }[];  // secret なら value は持たない
  danger: Partial<Record<DangerKind, ToolAction>>;           // 危険なコマンドの扱い（7 章）。省略は ask
  commands: (                                                // ユーザーが登録したコマンドの扱い（7 章）
    | { prefix: string[]; action: ToolAction }
    | { exact: string; cwd: string; action: ToolAction }     // 同じ場所での、まったく同じコマンド
  )[];
  disabledSafe: string[];                    // 読むだけの定番（7 章）のうち、許可から外したもの
}
```

- 秘密の値は `SecretStore` の `agent:<Bot の ID>:env:<名前>` に置く。API では保存済みかどうかだけを返し（`/v1/agents/:id/tool-secrets`）、Bot や項目を消すと一緒に消す
- フォルダは絶対パスで、保存するときに実在を確かめ、リンクはたどった先にする（既定の作業フォルダは作る）。実行するときに別の場所へのリンクに替わっていたら、実行しない。`/` とホーム全体は断る
- `PATH`、`HOME`、`TMPDIR`、`DYLD_*` は `env` に書けない
- 設定は呼ばれるたびに読む。動いている処理には、始めたときの設定が効き続ける
- `settings` を省略した更新では、今の値を保つ（`policies` と同じ）

## 5. 囲い

```ts
interface CommandSandbox {
  /** 使えなければ理由を投げる。道具の一覧を取るときに呼ぶ */
  check(): Promise<void>;
  start(p: SandboxSpec, onOutput: (chunk: string, stream: "stdout" | "stderr") => void): Promise<SandboxProcess>;
  close(): Promise<void>;                    // 動いているものをすべて止める
}
interface SandboxSpec {
  command: string; cwd: string; env: Record<string, string>;
  readPaths: string[]; writePaths: string[]; denyPaths: string[];
  network: boolean; timeoutMs: number;
}
interface SandboxProcess {
  done: Promise<{ exitCode: number; timedOut: boolean }>;
  kill(): void;                              // 子プロセスもまとめて止める
}
```

### ファイル

| 場所 | 読む | 書く |
|---|---|---|
| 作業フォルダ、`writePaths`、実行ごとの一時フォルダ | ○ | ○ |
| `readPaths`、`/opt/homebrew` | ○ | × |
| macOS の基本の場所（`/usr/bin`、`/System`、`/Library` など。MXC が常に許可する） | ○ | × |
| **常に禁止**：karakuri のデータ（`cfg.dataDir`、`cfg.dbPath`）、karakuri のソースと `.env`、`~/.ssh`、`~/.aws`、`~/.gnupg`、`~/.config/gh`、`~/Library/Keychains` | × | × |
| 使えるフォルダの中の、秘密のファイルとフォルダ（`.env`、鍵など。[file-tools.md の 5 章](file-tools.md#5-秘密のファイル)） | × | × |
| それ以外（ホームの残りなど） | × | × |

- スキルを選んだ Bot では、そのスキルのフォルダだけを読める。`cfg.dataDir` の禁止は、`skills` を除く中身のすべてに分かれる（[skills.md の 6 章](skills.md#6-スクリプトを動かす)）。`cfg.dataDir` を含むフォルダは、設定に指定できない
- 「常に禁止」は、上の階層を許可しても効く（MXC の `deniedPaths` は最も優先される）。設定画面で禁止の場所そのものを選んだら、保存時に断る
- karakuri のソースも禁止にする。書き換えられると、次の再起動で囲いの外のコードとして動くため。karakuri 自体を Bot に直させるときは、別の場所に clone する
- 中身を読めない場所でも、名前を知っていれば、あるかどうかと大きさは分かる。「常に禁止」の場所ではそれも分からない
- `/tmp` には書けないので、`TMPDIR` を実行ごとのフォルダに向け、終わったら消す

### ネットワーク

| 設定 | インターネット | localhost とこの Mac の LAN アドレス | 待ち受け |
|---|---|---|---|
| オフ | × | × | × |
| オン | ○ | × | × |

テスト用のサーバーを立てて自分でつなぐ、といった使い方はできない。Seatbelt では「自分が立てたサーバーだけ」を許可できず、karakuri の API まで開いてしまうため。

### 環境変数

親の環境変数は渡さない。`.env` の値やモデルの API キーは、karakuri のプロセスにあっても届かない。渡すのは次だけ。

- `PATH`（`/opt/homebrew/bin` とシステムの場所。スキル用の `.venv` があれば、その `bin` を先頭に足す）、`HOME`（作業フォルダ）、`TMPDIR`、`LANG`、`TERM`、`CURL_CA_BUNDLE`（[10 章](#10-実機で確かめたこと)）
- Bot の設定の `env`

`HOME` が作業フォルダなので、ユーザーの `~/.gitconfig` などは読まれない。

### 秘密の値を出力に残さない

Bot に渡した秘密の値が出力にあれば、`[秘密: 名前]` に置き換える。途中経過・結果・保存する全文のすべてで、モデルや DB に渡る前に行う。

- 区切れて届いた値も見つけられるよう、一番長い秘密の長さの分だけ末尾を持っておく
- 8 文字未満の値は、無関係な文字まで消えるので置き換えない。登録時にそう表示する
- base64 などに変換されたものは見つけられない。うっかりの漏れを防ぐもので、悪意への守りではない

## 6. 裏での実行

`background: true` なら、すぐに `job_id` を返す。ほかの実行と同じ囲いで動く。

- `command_output` は、前回読んだ後の出力と状態を返す。長ければ `maxResultTokens` で区切る
- Bot ごとに同時に 5 つまで。最長 24 時間で止める。終わったものは 1 時間、または新しい 20 件まで残す
- ほかの Bot の処理は見えず、止められない
- `command &` で残したものは、`run_command` が終わるときに MXC が止める。続けたいときは `background` を使うよう、道具の説明に書く
- Bot の返信を中断しても、裏の処理は止めない。普通の `run_command` は止める
- サーバーの停止・道具の無効化や設定の変更・Bot の削除・Bot から道具を外したときは、すべて止める。Bot の側の変更は `ToolDriver.releaseAgent?(agentId)` で伝える
- 記録は DB に残さない。再起動すると一覧は空になり、古い `job_id` には、見つからないことと、再起動なら止まっていることを返す

画面では、動いている処理を Bot の会話の上部に数で出し、開くとコマンド・経過時間・出力・停止ボタンを見せる。

| API | |
|---|---|
| `GET /v1/bots/:id/jobs` | 一覧 |
| `GET /v1/bots/:id/jobs/:jobId` | 出力も含めた詳細 |
| `POST /v1/bots/:id/jobs/:jobId/stop` | 停止 |

## 7. 危険なコマンドの承認

危険なコマンドは、`run_command` が `許可` や `自動` でも、既定で `承認が必要` にする。扱いは、種類ごとに Bot の設定で変えられる。理由は承認のカードに出す。

コマンドは [`unbash`](https://github.com/webpro-nl/unbash) で構文木にし、`&&` `;` `|` `$( )` の中のコマンドも 1 つずつ取り出す。`sh -c`、`env`、`xargs` の中は、取り出した後に自分でたどる。エラーが出たものは「読み解けない」とみなす。

判定は自作する。[`cc-safety-net`](https://github.com/kenryu42/cc-safety-net) は、規則とテストの例だけを参考にする。そのまま使わないのは、作業フォルダの `.cc-safety-net/` から設定を読むので Bot が規則を切れてしまい、扱いも「通す・止める」の 2 つしかないため。

| 種類（`DangerKind`） | 例 |
|---|---|
| `delete` まとめて消す | `rm -r`、`rm -f`、`find … -delete`、`git clean -f` |
| `discard` 変更を捨てる、外の履歴を書き換える | `git reset --hard`、`git push --force` |
| `push` 外に送る | `git push` |
| `publish` 公開する | `npm publish`、`gh pr create`・`merge`、`gh release create` |
| `remote-script` 取ってきたものをそのまま実行する | `curl … \| sh` |

このほかに、ユーザーが好きなコマンドを登録し、同じように扱いを選べる（`CommandSettings.commands`）。

- `docker` や `brew install` のように、先頭からの語で書く。`brew install` は `brew install jq` に当てはまり、`brew list` には当てはまらない
- `許可` は、名前だけで呼んだときに限る。`./git` や `PATH=. git` のように別の実体を指せる書き方には効かない。`承認が必要` と `禁止` は、その書き方でも効く
- `python` や `node` のように中で何でもできるものを `許可` にするときは、画面で注意を出す

- 承認のカードで「今後許可」「今後拒否」を選ぶと、ここに足される（[tool-approval.md の 11 章](tool-approval.md#11-承認カードの拡張)）

読むだけの定番は、最初から `許可` として扱う（画面で 1 つずつ外せる）：`ls`、`pwd`、`cat`、`head`、`tail`、`wc`、`grep`、`rg`、`git status`・`log`・`diff`・`show`。`rg --pre` や `git -c`、`git diff --ext-diff`・`--output` のように、別のコマンドを動かしたりファイルに書いたりできるオプションと、ファイルへの `>` が付いたものは除く。

種類にも登録にも当てはまらないコマンドは、`run_command` の決まり（既定は `自動`）に従う。

| 種類と登録したコマンドの設定 | 動き |
|---|---|
| 承認が必要（種類の既定）・禁止 | `run_command` の決まりと比べて、厳しい方にする |
| 自動 | 同じく厳しい方にする。`run_command` が `許可` でも、AI の判定を通す |
| 許可 | `run_command` が `自動` や `承認が必要` でも、そのまま実行する。ただし、コマンドの全体が `許可` にしたものだけでできているとき。`git push && python x.py` のようにほかのものが混ざれば、`run_command` の決まりに従う |

- `run_command` そのものを `禁止` にしていれば、`許可` にしたものも実行しない。`承認が必要` にすると、許可したもの以外は毎回聞く使い方になる
- 複数に当てはまれば、一番厳しい扱いにする（`git push --force` は `discard` と `push` の両方）。ただし `exact` の `許可` は、種類の `承認が必要` より優先する。ユーザーがそのコマンド自体を見て決めたものなので。`禁止` には勝てない
- 変えられるのは承認の扱いだけ。5 章の囲い（「常に禁止」の場所など）は、どの設定でも緩まない

`ToolDriver` に口を足し、`ToolGate` が決まりの結果と合わせる。

```ts
/** atLeast: 少なくともこの厳しさにする。allow: 全体が許可したものだけでできている */
assess?(tool: string, args: unknown, settings: Record<string, unknown>): { atLeast?: ToolAction; allow?: boolean; reasons?: string[] } | undefined;
```

- **読み解けないコマンドは、それだけでは承認に回さない。** 「分からないときは一番厳しく」という [#2 の原則](tool-approval.md#2-決めたこと)の例外。`$VAR` や `eval` のたびに承認を求めると、確かめずに押すようになる。囲いがあるので、被害は許可した範囲に収まる
- **Bot が作ったスクリプトの中は見ない。** `python x.py` が何をするかは分からない
- `sudo` は入れない。囲いの中では動かない
- 道具の説明には、コマンドを `like` の `許可` で許さないよう書く（`ls *` は `ls; rm -rf .` にも当てはまる）。条件の編集画面でも `command` には注意を出す

## 8. 守れないもの

- **名前で分からない秘密。** 使えるフォルダの中の `.env` や鍵は禁止にするが、ほかの名前のファイルに書いた秘密は読める（[file-tools.md の 6 章](file-tools.md#6-守れないもの)）
- **許可したフォルダの中。** 承認をすり抜けて作業フォルダを消すことはできる。大事なものは git などで戻せるようにしておく
- **ネットがオンのときの持ち出し。** 読めるものと渡した秘密は、どこへでも送れる。オンにする Bot には、読めるフォルダと秘密を最小限にする
- **ほかの道具からの持ち出し。** コマンドのネットがオフでも、結果は `web_fetch` の URL に載せられる。個人情報を扱う Bot では外すか承認にする
- **ユーザーが後で実行するもの。** Bot は作業フォルダの `.git/hooks` や `package.json` を書き換えられる。それをユーザーがターミナルで動かすと、囲いの外で動く。ふだん使っているリポジトリを、そのまま `writePaths` に入れない
- **OS の弱点。** カーネルはホストと同じ。素性の分からないコードを動かす用途には、VM の `CommandSandbox` を足す
- **Seatbelt の将来。** Apple は非推奨としている。なくなれば `check` が失敗し、道具が使えなくなる（囲いなしでは動かない）

## 9. 後で足すもの

| | やり方 |
|---|---|
| 接続先ドメインの制限 | 手元に中継サーバーを置き、MXC の `networkProxy` でそこだけにつながせる。個人情報を読み、コマンドでネットも使う Bot を作るときに |
| USB などの機器 | MXC には IOKit を許可する設定があるが、Node の API からは渡せない（1.2.0）。渡せるようになるのを待つか、`profileOverride` でルールを丸ごと書く。後者ではファイルとネットの制限も自分で書くことになる。つなぐ機器が決まってから |
| 終わったときに Bot を起こす | #10・#11 の、外からのきっかけで Bot を動かす仕組みに載せる |
| #27 コードの実行 | `run_command` で足りるかを、使ってみて決める |

## 10. 実機で確かめたこと

2026-12-16、MXC 1.2.0 と unbash 6.0.6。囲いの外へ出る試験は、囲いなしなら成功することも確かめた。

| | 結果 |
|---|---|
| `~/.karakuri`、ソースと `.env`、ホームのほかの場所、`/tmp` | 読めない・書けない。ホーム全体を許可しても `~/.karakuri` は読めない |
| シンボリックリンク、ハードリンク | 外に出られない |
| ネットがオフ | 外にも、localhost と LAN アドレスにもつながらない |
| ネットがオン | 外にはつながり、localhost と LAN アドレスにはつながらない |
| `open`、`launchctl` で外のプロセスを動かす | できない |
| `osascript` でほかのアプリを操作する | できない |
| 親の環境変数、キーチェーン | 見えない |
| 終了・制限時間・`kill` | `nohup … &` や `setsid` した孫も残らない |
| `git`、`node`、`npm`、`python3`、`rg` | 動く |
| launchd からの起動 | 同じ結果 |
| 5 つ同時に実行 | サーバーの遅れは最大 7 ミリ秒。囲いの準備も含めて、短いコマンドは 15〜30 ミリ秒 |

見つかった問題と対応：

- **karakuri が強制終了すると、動いていた処理が残る。** MXC は、karakuri が fork した専用の子プロセスで動かす。つながりが切れたら、子プロセスがすべて止めて終わる。試作で、残らないことを確かめた。環境変数の目印で後から探す方法は、`sleep` などの macOS 標準のコマンドで目印が見えず使えない
- **`curl` だけ、一部のサイト（`example.com`）の証明書を確かめられない。** 囲いの中では macOS の証明書の仕組みに届かないため。`/opt/homebrew/etc/ca-certificates/cert.pem` があれば `CURL_CA_BUNDLE` に渡す。なければ一部のサイトで失敗する
- **unbash は `sh -c '…'` の中、`sh` に渡すヒアドキュメントの中、`find -exec` の中を、別のコマンドとしては返さない。** 7 章のとおり自分でたどる。`r\m -r'f'` のような書き方は `rm -rf` として読める

残り：brew で入れたほかの道具は、使うときに確かめる。 MXC の利用状況の送信（telemetry）は、公式の README によると Windows だけで、macOS では何も送らない。

## 11. テスト

MXC の版を上げるときは、必ず macOS で `pnpm test` を通す。`packages/tools-command/test/sandbox.test.ts` が、10 章の主な項目を本物の囲いで確かめる（ほかの OS では飛ばす）。インターネットへの接続と、`open` での脱出は、テストに入れていないので手で確かめる。

囲いを偽物に差し替えて確かめること：

- 囲いが使えないとき、コマンドは実行されず、Bot は返事をする
- 区切れて届いた秘密の値も置き換わり、途中経過・結果・全文・API のどこにも出ない
- `run_command` を `許可` にしていても、危険なコマンドは既定で承認待ちになる。`禁止` は緩まない
- 種類や登録したコマンドを `許可` にしても、ほかのコマンドが混ざれば `run_command` の決まりに従う
- ほかの Bot の処理は、見ることも止めることもできない
- 中断・制限時間・Bot の削除・道具の無効化で、処理が止まる
- `settings` を省略した更新で、設定が消えない
