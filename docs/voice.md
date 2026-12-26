# 設計：音声対話モード（リアルタイム音声通話・speech.cpp 連携）

状態：設計中。2026-12-18。対象は [#46](https://github.com/KarakuriAgent/karakuri/issues/46)（関連：[#25](https://github.com/KarakuriAgent/karakuri/issues/25) 音声入力、[#26](https://github.com/KarakuriAgent/karakuri/issues/26) 読み上げ）。土台は [docs/architecture.md](architecture.md)、[docs/bot-ui.md](bot-ui.md)、[docs/model-override.md](model-override.md)、[docs/tool-approval.md](tool-approval.md)

## 1. 目的と範囲

Web 画面（PC・スマホ）およびモバイル音声アシスタントアプリ（Even Realities G2 スマートグラス・EarFun Clip 2 イヤホン連携の `hermes-voice-assistant-mobile` 移行先）から、Bot やチャット用エージェントとハンズフリーで自然なリアルタイム音声通話ができるようにする。

手元のマシンで動く `speech.cpp`（`speech serve` による `Haas` + `Silero VAD` のリアルタイム音声認識と、`Irodori-TTS` などのストリーミング音声合成）につなぎ、AI が話している途中の声による割り込み（Barge-in）や、考え中・道具の実行中の言い足し（`steer`）・中止（`abort`）をサーバー側で一貫してさばく。

| | 今回作る | 今回は作らない |
|---|---|---|
| 音声エンジン | `speech.cpp`（`GET /v1/models`・`WS /v1/realtime`・`POST /v1/audio/speech`）。ポート `SpeechBackend` で包み、将来の別エンジン差し替えに備える | クラウド音声 API のアダプター（必要になったら `SpeechBackend` の実装を足す） |
| 対象 | Bot の会話（`/b/:id`）と話題ごとのチャット（`/c/:id`、`/new`）の両方 | 複数の人間・複数の Bot が同時に 1 つの通話へ参加する会議通話 |
| 対話の動き | 常時マイク送信（全二重）、発話中の割り込み停止、実行中の追加発言（`steer`）と中止（`abort`）、文単位の先行音声合成、再生位置に合わせた字幕同期 | LLM を通さず音声対話モデル（`haru-4b` の `/v1/dialogue` など）に直接つなぐ方式（Bot の記憶・道具・承認・Bot 間連携が使えなくなるため） |
| 単発の読み上げ | 設定画面の「試しに聴く」と、モバイルアプリの待機中通知読み上げに使える `POST /v1/voice/tts` | 過去の任意の吹き出しを 1 件ずつ再生するボタン（#26 で必要なら同じ API を使って足す） |
| 画面 | 会話ヘッダー右上の通話ボタンと、中央の相手アイコン領域を少し大きくして展開する通話中 UI、設定の「音声」タブ、Bot ごとの声設定 | カメラ映像や画面共有を伴う通話 |
| 認証 | Web のセッション Cookie に加え、モバイルアプリ・常駐クライアント向けの個人用 API トークン（`Bearer krk_...`） | トークンごとの細かい権限スコープ分け（持ち主本人用のため全権限とする） |

## 2. 決めたこと

- **対話の頭脳はすべてサーバー（karakuri）に置き、クライアントは全二重の入出力に徹する。** クライアント（Web 画面・Android アプリ）は通話中マイクの PCM 音声を止めずに送り続け、サーバーから届いた音声を順番に再生し、`tts.clear` が届いたら再生待ちの音声を即座に捨て、届いた状態・字幕を画面や Even G2 に出すだけにする。Web 画面とモバイルアプリで**まったく同じ WebSocket プロトコル（`WS /v1/voice`）**を使う
- **音声エンジンの設定は、LLM の「プロバイダー / モデル」と混ぜない。** チャットのモデル選択や記憶整理・自動判定のモデル一覧に音声モデルが混ざらないよう、全体の「音声」設定と Bot ごとの「声」設定に分ける
- **会話の実行は既存の `BotService` / `ChatService` と `RunExecutor` をそのまま通す。** 通話で話した内容もすべて通常の `ChatMessage` として履歴と中期・長期記憶に残り、道具の許可・自動判定・承認・同じグループ内の `message_agent` も文字チャットとまったく同じ守りで動く
- **会話の先頭側（システムプロンプト・道具定義・過去履歴）を書き換えず、音声の決まりは通話の最初の発言に添える（omlx 等の KV キャッシュ保護）。** 通話の開始・終了のたびに `systemPrompt` を変えると、道具定義や過去履歴まるごとのプロンプトキャッシュが毎回消えてしまう。逆に決まりを固定のシステムプロンプトに置くと、音声を使わない文字チャットや Bot の実行にも毎回入ってしまう。また Hermes のようにユーザー発言の本文に `[音声チャットモード]` を直書きすると、画面の吹き出しや記憶が汚れる。そこで、通話からの発言には `ChatMessage.meta.voice = true` を付け、モデルへ渡すときだけ `<message from="user" mode="voice" at="…">` に変換する。音声の決まり（前置き・長文列挙・Markdown 記号・URL の読み上げは省き、結論と要点だけを原則 1〜3 文程度の自然な話し言葉で答える。終話の `[[END_SESSION]]`。Irodori v5 のときは表現タグの規約も）は、**その通話の最初の発言にだけ** `meta.voiceGuide`（`basic` / `irodori-v5`）として保存し、モデルへ渡すときに `<voice-guide>…</voice-guide>` として `<message>` の前に描き直す（長期記憶の `<recall>` と同じ扱い）。保存した印から毎回同じ文字列を作るので、過去の履歴は 1 トークンも変わらない。どの決まりを添えるかは通話の開始時の probe で決め、実行のたびに `speech.cpp` へ問い合わせない。履歴の切り詰めで添えた発言が見えなくなったら、次の発言に添え直す。これにより **文字チャット ↔ 音声通話を何度行き来しても先頭からの KV キャッシュが壊れず、文字チャットに音声の決まりが入らず、画面の吹き出しも汚れない**
- **通話の終わりはモデルが `[[END_SESSION]]` で知らせる。** ユーザーが「終わり」「おやすみ」などで通話を締めたら、モデルは短い締めの返答の末尾に `[[END_SESSION]]` を付ける。サーバーはこのタグを読み上げ・字幕・画面から取り除き、実行が終わって締めの声を再生し終えたところで通話を `farewell` として閉じる（途中の文にタグが紛れても、実行が終わるまでは切らない）
- **Irodori-TTS v5 で読み上げるときだけ、表現タグを使う。** 合成モデルが Irodori v5（`speech.cpp` の `/v1/models` の `architecture` / `version`、なければ名前で判定）のときは、モデルに話し方タグ `[gentle, breathy]`・音声イベントタグ `[soft breathy giggle]`・7 種のスコープタグ（`<soft>` `<whisper>` `<slow>` `<fast>` `<forceful>` `<emphasis>` `<stress>`）を付けさせ、そのまま合成に渡す。文に区切って合成するため、文をまたぐスコープタグと話し方タグは次の文の頭に補い、開閉の釣り合いもサーバーで整える。字幕・画面にはタグを取り除いた文を出す。Irodori 以外のモデルでは、モデルが書く形（英小文字で始まる `[...]` とスコープタグ）だけを取り除き、`[OK]` のような普通の文字は読み上げる
- **通話中は裏の記憶整理・要約 LLM 呼び出しを通話終了まで保留し、ローカル LLM（omlx）の GPU と KV キャッシュを会話に専念させる。** 音声通話では応答終了の 1〜2 秒後にすぐ次の発話が来るため、ターン間の隙間に裏の中期記憶整理や長期記憶の要約抽出（別プロンプトの推論）が同じ omlx に走ると、次の音声応答が待たされたり KV キャッシュスロットを押し出したりする。通話セッションが接続中の間はそれらの裏ジョブを一時保留して通話終了（`session.ended`）後にまとめて走らせ、逆に話している最中の途中認識（`delta`）では既存の `draft()`（長期記憶の先行検索）を呼んで話し終わりの待ち時間を減らす
- **通話の開始と終了も会話履歴に残し、UI 上でひと目で分かるようにする。** 通話が始まったときと終わったときに、履歴用の通話レコード（`📞 音声通話を開始` / `📵 音声通話を終了（3分12秒）`）を `messages` テーブルに保存し、`/v1/events` でも配信する。リロードしても別端末で見ても「どこからどこまでが通話だったか」が LINE や Discord の通話履歴のように残る一方、モデルへの入力（`toPiMessages`）や中期・長期記憶の取り込み対象からは除外してトークン消費とキャッシュ破壊を防ぐ
- **割り込み（Barge-in）は「まず音を止め、言葉と確定してから実行を動かす」の 2 段にする。** 咳払いや物音で進行中のツール実行が壊れるのを防ぐため、`speech.cpp` の VAD が `speech_started`（話し始めから約 0.26 秒）を出した時点ではクライアントへ `tts.clear`（再生停止）を送って合成ストリームを止めるだけにする。続く `completed` が空文字（雑音）なら実行は壊さず、実際の言葉が確定したときだけ状態に応じて `abort` または `steer` する
- **声と字幕のズレを、文単位のセグメントと再生開始通知（`tts.played`）で防ぐ。** `Irodori-TTS`（Apple Silicon Metal で RTFx 8〜22 倍）は再生よりはるかに速く先の文まで音声を作り終えるため、生成と同時に字幕を更新すると、耳では 1 文目を聞いているのに Even G2 や画面には 3 文目が出てしまう。文ごとに `segmentId` を振って `tts.segment_start` → 音声バイナリ の順に送り、クライアントが実際にその文の再生に入った瞬間に字幕を切り替えて `tts.played` を返す
- **Web の通話 UI は別窓を浮かべず、既存の上部中央アイコンをその場で通話モードに広げる。** 会話履歴を覆い隠すフローティングカードは出さず、`Conversation.tsx` の上部中央にある相手の `Avatar` を少し大きくして状態リングと操作ピル（スピーカー・マイクミュート・終了）を添える。通話中も背後の履歴スクロール・承認カードの操作・テキスト入力欄からの URL 貼り付け送信がそのまま使えるようにする
- **音声を使わない環境では一切邪魔をしない。** 音声設定が「使わない」または音声エンジンが未接続のときは、会話画面に通話ボタンを出さない

## 3. データと設定

### 全体の音声設定（`Settings.voice`）

`settings` テーブルは JSON（`doc`）保存のため、DB スキーマの変更なしで `Settings` に `voice?: VoiceSettings` を足す。

```ts
export interface VoiceSettings {
  enabled: boolean;
  kind: "speech.cpp";
  /** 既定は "http://127.0.0.1:8080" */
  baseUrl: string;
  asr: {
    /** 発話終わりとみなす無音時間（ms）。既定 500 */
    silenceDurationMs?: number;
    /** VAD の発話判定しきい値（0〜1）。既定 0.5 */
    threshold?: number;
    /** Haas v1.5 対応時のみ: verbatim（そのまま） / intended（フィラー・言い直し整形） */
    transcriptMode?: "verbatim" | "intended";
    /** Haas v1.5 の Focus mode で追う声の名前（画面から登録した声の id か、--add-voice で直接付けた名前。12 章） */
    focusVoice?: string;
    /** 登録済み Bot の名前を自動で認識のカスタム語彙（keywords）に渡すか。既定 true */
    autoBotKeywords?: boolean;
    /** 追加のカスタム語彙（1 項目ずつ "karakuri=カラクリ" や "渋谷" の形） */
    customKeywords?: string[];
  };
  tts: {
    /** speech.cpp の声の名前（--add-voice の名前、Qwen3-TTS の話者名、または Irodori の "none"） */
    voice: string;
    /** Irodori v5（pdd4 など）の声質指定（例: "明るく落ち着いた若い女性の声"） */
    voiceCaption?: string;
    /** 話し方の指示（例: "穏やかに自然なテンポで"） */
    instructions?: string;
    /** 話速（既定 1.0） */
    speed?: number;
  };
}
```

- **起動時のローカル自動検出**：`voice` が未設定のとき、`LocalProviderSeeder` と同じタイミングで `http://127.0.0.1:8080/v1/models` を 1.5 秒タイムアウトで確認し、`owned_by === "speech.cpp"` の合成モデルと認識モデルが見つかれば初期値（`enabled: true`, `voice`: 最初の登録ボイスまたは `"none"`）を入れる。ユーザーが一度でも設定画面でオフにした後は勝手に有効化しない

### Bot・エージェントごとの声設定（`AgentProfile.voice`）

`agents` テーブルも JSON（`doc`）保存のため、`AgentProfile` に任意の `voice?: AgentVoiceConfig` を足す。省略時は全体の `Settings.voice.tts` を使う。

```ts
export interface AgentVoiceConfig {
  voice?: string;
  voiceCaption?: string;
  instructions?: string;
  speed?: number;
}
```

### モバイル・常駐連携用の個人用 API トークン（`api_tokens`）

現在の認証はブラウザ用の `krk_session` Cookie（作成から固定 168 時間で失効＋状態変更時に `Origin` 一致必須）と OIDC IdP 発行の Bearer JWT のみとなっている。スマホのロック画面やイヤホンの 1 タップから即座に音声対話を始めるモバイルアプリが期限切れで止まらないよう、設定画面で発行・失効できる個人用 API トークンを足す。

```ts
export interface ApiTokenView {
  id: string;
  label: string;
  /** 発行した人のメール。KARAKURI_ALLOWED_EMAILS から外れたら即無効 */
  email: string;
  createdAt: string;
  lastUsedAt?: string;
}
```

- トークン文字列は `krk_` + 32 バイトの暗号論的乱数（`base64url`）。平文は作成時の応答（`POST /v1/tokens`）に 1 度だけ返し、DB（`api_tokens(id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, doc TEXT NOT NULL)`）には `auth_sessions` と同じく **SHA-256 ハッシュだけ**を保存する
- `OidcAuth.apiMiddleware()`（および `WS /v1/voice` の接続認証）で `Authorization: Bearer krk_...` を受けたらハッシュで照合し、`isAllowed(email)` を確かめて `authVia: "bearer"` として通す（Bearer のため CSRF の `Origin` 検査は不要）

## 4. 全体の流れと `speech.cpp` とのつなぎ方

```text
[Web 画面 / Android (EarFun・Even G2)]
   │  ▲
   │  │ WS /v1/voice
   │  │  ・上り Binary: マイク PCM (16kHz または 24kHz, s16le mono)
   │  │  ・上り JSON  : session.start / tts.played / input.interrupt / input.mute / session.stop
   │  │  ・下り Binary: TTS 音声 PCM (24kHz または 48kHz, s16le mono)
   │  │  ・下り JSON  : session.ready / user.speech_started / user.transcript /
   │  │                 agent.status / tts.segment_start / tts.segment_end / tts.clear / session.ended
   ▼  │
[VoiceSessionService (packages/core)]
   ├──▶ SpeechBackend (packages/voice-speechcpp)
   │      ├─ WS ws://127.0.0.1:8080/v1/realtime (Silero VAD + Haas, 24kHz PCM 入力)
   │      └─ POST http://127.0.0.1:8080/v1/audio/speech (Irodori-TTS 等, response_format: "pcm")
   │
   └──▶ BotService / ChatService
          └─ send / steer / abort / EventHub 購読（他 Bot からの非同期返信も拾う）
```

### サンプルレートの扱い

| 区間 | レート・形式 | 扱い |
|---|---|---|
| クライアント → karakuri（上り） | `16000 Hz` または `24000 Hz`（`s16le` mono） | `session.start` の `inputSampleRate` で宣言する。ブラウザとスマホ本体マイクは `24000 Hz`、Even G2 の BLE LC3 マイクは `16000 Hz` でそのまま送れる |
| karakuri → `speech.cpp` `/v1/realtime` | **`24000 Hz` 固定**（`s16le` mono、base64） | `speech.cpp` の Realtime API は `24000 Hz` 以外を拒否するため、クライアントから `16000 Hz` で届いた場合は `voice-speechcpp` 内で `16kHz → 24kHz`（線形またはポリフェーズ 3:2 補間）に変換して `input_audio_buffer.append` する |
| `speech.cpp` `/v1/audio/speech` → karakuri | モデルのネイティブレート（`Irodori-TTS` は `48000 Hz`、`Qwen3-TTS` は `24000 Hz`） | レスポンスヘッダーの `X-Sample-Rate` から読み取る |
| karakuri → クライアント（下り） | `outputSampleRate`（既定はモデルのレート、モバイル指定時は `24000 Hz` 可） | `session.start` でクライアントが `preferredOutputSampleRate: 24000` を求めた場合（外出先のモバイル回線節約など）は 2:1 デシメーションして送る。実際に送るレートは `tts.segment_start` と `session.ready` で伝える |

### 文単位の先行 TTS パイプライン

LLM の全文出力を待ってから音声合成を始めると応答が遅くなるため、`RunEvent` の `text.delta` を受け取りながら文単位で先行合成する。

1. `text.delta` をバッファに貯め、文末（`。`・`！`・`？`・改行、または 60 字を超える読点 `、`）が来た時点で 1 セグメント（`segmentId`）として切り出す。Irodori のタグ（`[...]`・スコープタグ）の中や、書きかけのタグの途中では切らない。素の `<` や閉じていない `[` は普通の文字として扱う
2. 切り出した文から音声読み上げに不要な記法（コードブロック→「コードは画面を見てください」、Markdown リンク `[文字](URL)` → `文字`、強調記号 `*` / `#` の除去）を整える（会話履歴の DB には元の Markdown がそのまま保存される）
3. 合成キューに積み、前の文の再生を待たずに `POST /v1/audio/speech`（`response_format: "pcm"`）へ順次リクエストする
   - `speech.cpp` が知らないフィールドを送ると `400` で弾かれるため、`GET /v1/models` で取得したその合成モデルの `speech.options` に含まれる項目（`voice`・`voice_caption`・`instructions`・`speed` など）だけを選んで送る
4. 各セグメントの音声ストリームを送る直前に JSON で `tts.segment_start { segmentId, text, sampleRate }` を送り、続けてそのセグメントの PCM チャンクをバイナリフレームで流し、送り終えたら `tts.segment_end { segmentId, samples }` を送る

## 5. 割り込み・言い足し・非同期返信のさばき方

通話セッション中、サーバーの状態とユーザーの発話を次のように組み合わせる。

| 今の状態 | 起きたこと | karakuri の動き |
|---|---|---|
| **待機中** | `completed`（確定テキスト） | 空文字（雑音のみ）なら無視。文字があれば `BotService.send`（または `ChatService.send`）で新しい実行を始める |
| **AI が発話中**（クライアントで未再生の音声が残っている） | VAD の `speech_started` | ① 即座にクライアントへ `tts.clear` を送って音を止める ② 進行中の `POST /v1/audio/speech` と未送信の合成キューを `AbortController` で止める（LLM 実行自体はまだ止めない）③ 読み上げていた実行は「もう読まない実行」にし、残りの文は読み上げない。前の返答の再生だけが残っていて今の実行がまだ考え中なら、その実行はそのままにする |
| **AI が考え中・回答中**（道具を実行していない） | `completed` が届いた | 文字が空（咳払い・物音）なら何もしない。言葉が入っていれば、その実行を「もう読まない実行」にして `abort` し、**実行が終わる（`run.completed` / `run.failed`）のを待ってから**、新しい発言を新しい実行として送る。止めた実行の発言は履歴に残るので、モデルは前の発言も踏まえて答える |
| **AI が道具を実行中** | `completed` が届いた | 発言（「あ、やっぱり明日の分にして」など）は **`steer`（実行中会話への差し込み）** で合流させる。道具の結果と一緒に、次の生成の前に会話に入る。差し込めず順番待ちになったら、止めて終わるのを待ってから順番待ちの発言で新しい実行にする |
| **道具の承認待ち** | `approval.requested` | 下の「通話中の承認」のとおり、声で聞いて承認か拒否だけで答えてもらう |
| **質問待ち** | `question.asked` | Web 画面（`handsFree: false`）では「画面で確認を待っています」と 1 文読み上げ、背後のカード操作を待つ。ハンズフリー端末（`handsFree: true`）では Bot が止まらないよう自動で見送り（`decline`）、理由を声で答える |
| **同じグループの別 Bot からの返信到着** | `EventHub` で対象 Bot の新しい実行が始まった | 通話セッションが繋がっている間は、`message_agent` の返信で始まった自律実行の応答も同じ通話ストリームに流して読み上げる |
| **クライアントからの明示操作** | `input.interrupt`（EarFun 1 タップ等） | `tts.clear` ＋ 合成中断 ＋ 実行中なら `abort` し、即座に聞き取り待機へ戻す |
| **終話** | 終了意図または無音時間切れ、`session.stop` | モバイル（`autoEndOnFarewell: true`）では、終了の挨拶に付けた終話トークンまたは `silenceTimeoutSeconds` 経過で最後の読み上げ完了後に `session.ended` を送って閉じる。Web 画面ではユーザーが赤い終了ボタンを押すまで繋ぎっぱなしにする。`session.stop` は通話だけを終え、実行中の作業は続く。音声アシスタントのアプリ（[karakuri-voice-assistant](https://github.com/KarakuriAgent/karakuri-voice-assistant)）は、ユーザーが閉じるときに `input.interrupt` を先に送り、作業も止める（閉じた後もスマホの操作が続かないように） |

- **言い足し（`steer`）は道具の実行中だけにする。** pi の `steer` は「今の返答が書き終わってから」会話に入る。考え中に言い足すと、前の質問への答えが最後まで書かれて読み上げられ、言い足しはその後で初めてモデルに届く。道具の実行中なら、道具の結果と一緒に次の生成の前に届くので、言い足しとして意味を持つ
- **通話中の承認は、声と 2 つのボタンだけで決める。**
  - **対象**：通話している会話の承認と、通話で頼んだことから続く連鎖（`chainId` が通話中に送った依頼）の中でほかの Bot が出した承認。関係のない承認は今までどおりカードと通知だけ
  - **聞き方**：1 件ずつ「{Bot}が、「道具」の承認を求めています。内容は…。承認しますか。」と読み、クライアントには `approval.prompt` を送る。Web はダイアログ、Android は通話バーと通知に「承認」「拒否」だけを出す
  - **答え方**：「承認・はい・yes・ok・イエス・オッケー・オーケー」と「拒否・いいえ・no・ノー・だめ・キャンセル」を、発話全体との一致で決める（語尾の「お願いします」などは除く）。モデルには解釈させない。ほかの言葉には「承認か拒否で答えてください。」と返し、実行の中止や言い足しにはしない
  - ボタンなら `approval.decide` を送る。カードで決めた場合や期限切れは `approval.closed` で閉じる
  - **今後も許可・拒否は出さない。** 通話中は、カードの「今後も…」も隠す。2 分答えがなければ見送る（拒否）
- **止めた実行の文は、終わるまで読まない。** `abort` は非同期で、止まり切るまでの間にも `text.delta` が届き、最後の `message.completed` / `run.failed` では書きかけの文が flush される。止めると決めた実行の runId を「もう読まない実行」として実行が終わるまで覚えておき、その実行の delta・flush・承認の案内・合成キューに残った文をすべて捨てる。また、読むのは今の実行（`run.started` で受け取った runId）の文だけにする
- **止め終わってから次を送る。** 止まり切る前に次を送ると、チャットでは「実行中」で弾かれ、Bot では止まりかけの実行に言い足しとして入って一緒に捨てられることがある。止めた実行の `run.completed` / `run.failed` を待ってから送る（届かなくても 8 秒で進める）
- **確定した発言は 1 つずつ順に処理する。** 前の発言の「止めて終わるのを待つ」の途中で次の発言が来ても、順番が入れ替わらないようにする。仮吹き出しを消すための確定の字幕（`user.transcript`）だけは、すぐに返す
- **通常チャット（`/v1/sessions`）での `steer`**：`RunExecutor.steer` / `RunRegistry.steer` はセッションの種類に関わらずすでに動作するため、`ChatService` にも薄い `steer(sessionId, input)` を公開して Bot と同じ動きに揃える
- **どこまで聞こえたかの把握**：クライアントは各セグメントの再生が始まった時点で `tts.played { segmentId }` をサーバーへ送る（ネットワーク遅延や先行合成があっても、どの文までユーザーの耳に入ったかをサーバーが把握できる）

## 6. API と WebSocket プロトコル

### HTTP API

すべて `/v1/*` の下に置き、`OidcAuth.apiMiddleware()`（セッション Cookie または Bearer JWT / 個人用 API トークン）を通す。

| メソッド | パス | 説明 |
|---|---|---|
| GET | `/v1/voice/status` | 音声対話の状態。`{ enabled, connected, kind, models?: { tts?, asr?, vad? }, voices: string[], capabilities: { serverVad, transcriptMode, focusVoice, voiceCaption }, error? }` |
| POST | `/v1/voice/test` | 設定画面の「試しに聴く」。`{ tts?: AgentVoiceConfig, text?: string }` を受け、音声（`audio/wav`）を返す |
| POST | `/v1/voice/tts` | 単発の読み上げ（モバイルの待機中通知読み上げ等）。`{ text, agentId?, responseFormat?: "wav" \| "pcm" }` |
| GET | `/v1/tokens` | 個人用 API トークンの一覧（平文は返さない） |
| POST | `/v1/tokens` | `{"label":"Pixel / EarFun"}` で発行。`{ token: "krk_...", item: ApiTokenView }` を 1 度だけ返す |
| DELETE | `/v1/tokens/:id` | トークンの失効・削除 |
| GET（WS） | `/v1/voice` | 音声対話 WebSocket（`@hono/node-ws` で Upgrade） |

- WebSocket Upgrade リクエストでも、Cookie 認証のときは `Origin` ヘッダーが `KARAKURI_PUBLIC_URL` に含まれることを必ず確かめる（Cross-Site WebSocket Hijacking 防止）。`Authorization: Bearer`（またはネイティブ環境でヘッダーが付けられない場合の短命チケットではなく、Android `OkHttp` は WS Upgrade に `Authorization: Bearer krk_...` をそのまま付与できる）では Bearer 検証を行う

### WebSocket フレーム（`WS /v1/voice`）

1 本の WebSocket 上で、**テキストフレーム＝JSON 制御イベント**、**バイナリフレーム＝生 PCM（`s16le` mono）** を流す。

#### クライアント → サーバー

```ts
type VoiceClientEvent =
  | {
      type: "session.start";
      /** Bot と話すなら botId、話題ごとのチャットなら sessionId（省略時は新規チャット作成） */
      target: { kind: "bot"; botId: string } | { kind: "chat"; sessionId?: string };
      inputSampleRate: 16000 | 24000;
      preferredOutputSampleRate?: 24000 | 48000;
      /** チャット画面の一時モデル変更やモバイルプリセットの上書き */
      override?: ModelOverride;
      /** ロック画面・イヤホン等のハンズフリー端末か（質問の自動見送り・終話判定に使う） */
      handsFree?: boolean;
      silenceTimeoutSeconds?: number;
    }
  | { type: "tts.played"; segmentId: number }
  | { type: "tts.PlaybackFinished"; segmentId: number }
  | { type: "input.mute"; muted: boolean }
  | { type: "input.interrupt" }
  | { type: "approval.decide"; approvalId: string; decision: "approve" | "deny" }
  | { type: "session.stop" };
```

#### サーバー → クライアント

```ts
type VoiceServerEvent =
  | {
      type: "session.ready";
      sessionId: string;
      agentId: string;
      agentName: string;
      inputSampleRate: 24000 | 16000;
      outputSampleRate: number;
    }
  | { type: "user.speech_started" }
  | { type: "user.transcript"; text: string; final: boolean }
  | {
      type: "agent.status";
      phase: "listening" | "thinking" | "tool" | "speaking" | "waiting_approval";
      label?: string;
      runId?: string;
    }
  | { type: "tts.segment_start"; segmentId: number; text: string; sampleRate: number }
  | { type: "tts.segment_end"; segmentId: number; samples: number }
  | { type: "tts.clear"; reason: "barge_in" | "interrupt" | "abort" }
  | { type: "approval.prompt"; approval: { id: string; agentName: string; tool: string; label?: string; detail?: string; expiresAt: string } }
  | { type: "approval.closed"; approvalId: string; status: string }
  | { type: "session.ended"; reason: "user" | "farewell" | "silence_timeout" | "error"; message?: string }
  | { type: "error"; code: string; message: string };
```

## 7. Web 画面の UI

### 会話画面（`Conversation.tsx`）の通話 UI

会話を覆い隠す別枠のフローティングウィンドウは作らない。今の上部中央に浮いている相手アイコン（`Avatar`）のレイアウトをそのまま活かし、通話が始まったらその中央アイコン領域が少し大きくなって通話中 UI に変わる形にする。

```text
【通常時（音声が有効なとき）】
┌──────────────────────────────────────────────────────────┐
│ [≡]                   ( アイコン )               [📞] [⋯] │
│                      [ アルゴリズムの犬 ]                 │
│                                                          │
│   （いつもの会話履歴・吹き出し・道具カード）             │
└──────────────────────────────────────────────────────────┘

【通話ボタン [📞] を押して通話中のとき】
┌──────────────────────────────────────────────────────────┐
│ [≡]                  (( 大きめアイコン ))             [⋯] │
│                     ((  状態リング/波形  ))               │
│                      [ アルゴリズムの犬 ]                 │
│                       聞いています… · 01:24               │
│                    [ 🔊   |   🎤   |   📵 ]               │
│                                                          │
│   （会話履歴は隠れずそのまま見られ、通話の発言も流れる） │
│   （承認カードが出たらその場で押せる・下から文字も送れる）│
└──────────────────────────────────────────────────────────┘
```

- **右上の通話開始ボタン（`Phone`）**：
  - `voiceStatus.enabled && voiceStatus.connected` のときだけ、右上メニュー（`⋯`）の左横に同じ丸ボタン（`size-10 rounded-full`）で出す。未設定や `speech.cpp` 停止中は出さない
- **中央アイコンの通話モード展開**：
  - 通常時 `size-14`（56px）の `Avatar` を、通話中は `size-20`〜`size-24`（80〜96px）へトランジションで滑らかに拡大する
  - アイコンの周囲に、エージェントのアクセントカラー（`--accent`）を使った状態アニメーションを出す：
    - `listening`（聞き取り中）：マイク入力音量に軽く反応する穏やかなリング
    - `thinking` / `tool`（考え中・道具実行中）：既存の `working` リング回転
    - `speaking`（相手が発話中）：再生中の TTS 音声の振幅に合わせて揺れるリング
  - 名前ピルのすぐ下に、1 行の短いステータス（`聞いています…` / 自分の認識途中テキスト / `考え中…` / `ツール実行中: web_search`）と通話経過時間を出す
  - その下にコンパクトなカプセル型操作バーを並べる：
    - **スピーカーボタン（`Volume2` / `VolumeX`）**：読み上げ音声のミュート切り替え（急な来客時に音だけ消して文字で見る用途）
    - **マイクボタン（`Mic` / `MicOff`）**：こちらからのマイク送信の一時ミュート（`input.mute`）
    - **通話終了ボタン（赤い `PhoneOff`）**：通話を切る（`session.stop`）
- **会話履歴へのリアルタイム反映と永続保存**：
  - 通話だけの使い捨て画面にはせず、**自分が話した言葉も AI の発話もすべてリアルタイムに下のチャット欄の吹き出しへ反映し、通話を切った後もそのまま通常の会話履歴（および中期・長期記憶）として残す**
  - **通話開始・終了の履歴表示と音声発話印**：
    - 通話が始まった時点と終わった時点で `messages` に通話イベント用の `ChatMessage`（例：`meta.call: { event: "started" } | { event: "ended", durationSeconds: number }`）を保存し、会話タイムラインの中央に控えめな区切りピル（**`📞 音声通話を開始 · 22:55`** ／ **`📵 音声通話を終了 · 3分12秒`**）として表示する
    - これにより、後から履歴を見返したときや別端末で開いたときも通話区間と通話時間がそのまま分かり、通話中の発言吹き出し（`meta.voice: true`）にも小さなマイク印を添えられる
    - 通話イベント用のレコードは画面表示専用とし、`visibleHistory` / `toPiMessages` / `memory-rules` / 長期記憶の索引からは除外する
  - **自分の声（読み取り）**：話し始めて `user.transcript`（`final: false`）が届いた瞬間から、会話末尾の右側に入力中の仮吹き出しを出して喋るそばから文字を伸ばし、話し終えて `run.started`（または `message.injected`）が届いた時点で確定のユーザー吹き出しにそのまま置き換える
  - **AI の発話と道具**：サーバー側で実行が始まると、Bot の会話（`useBotChat.ts`）は既存の `/v1/events` → `/v1/runs/:runId/events` 購読によって「考えています…」・道具の実行カード・アシスタント吹き出しの `text.delta` がリアルタイムに描画される。話題ごとの通常チャット（`useChat.ts`）にも同じく `/v1/events` の `run.started`（自分の `sessionId` 分）から実行ストリームへつなぐ購読を足し、どちらの画面でもリアルタイムに吹き出しが伸びて履歴に残るようにする（スマホから通話している最中に PC で同じ会話を開いていても、リアルタイムに吹き出しが増えていく）
  - **レイアウトと入力欄との共存**：ヘッダーが縦に少し広がる分だけ、通話中はメッセージ一覧の上パディング（`pt-32` → `pt-52`）を広げて最初の吹き出しが隠れないようにする。下部のテキスト入力欄やモデル変更ピル（`ModelOverridePicker`）もそのまま触れ、URL やコードをテキストで貼り付けて「これ読んで」と声で頼む使い方もできる
- **新規チャット（`/new`）での通話開始**：
  - `/new` でまだセッションがない状態で通話ボタンを押したときは、`session.start`（`sessionId` 省略）でサーバーが新しいチャットセッションを作って `session.ready` で `sessionId` を返し、画面の URL も `/c/<sessionId>` に切り替える

### 設定画面

1. **「音声」タブ（`/settings/voice`）**：
   - 音声エンジン：`使わない` / `speech.cpp`
   - 接続先 URL（`http://127.0.0.1:8080`）と「接続を確認」ボタン
   - 検出されたモデルの表示（合成：`Irodori-TTS-...`、認識：`Haas-ja-v1.5`、VAD：`silero-vad`）。`silero-vad` が読み込まれていないときは「発話の自動区切りと割り込みには `silero-vad` を一緒に起動してください」と案内を出す
   - 既定の声（`voice` の選択、対応モデルなら `voiceCaption`・`instructions`・`speed`）と **「試しに聴く」** ボタン
   - 認識の調整：無音の区切り時間（`silenceDurationMs`）、Haas v1.5 対応時のみフィラー整形（`transcriptMode`）と声紋（`focusVoice`）、Bot 名の自動語彙登録スイッチと追加の固有名詞リスト
2. **エージェント・Bot 編集画面（`AgentForm.tsx`）**：
   - 音声が有効なとき、「声」欄（`共通の設定を使う` ／ `この Bot だけの声を設定する` ＋「試しに聴く」）を表示する
3. **「一般」タブ（`GeneralTab.tsx`）**：
   - アカウント欄の下に「API トークン」カードを足し、モバイルアプリ用のトークン発行（1 度だけ表示＆コピー）と一覧・削除ができるようにする

## 8. 気をつけること・守れないもの

- **スピーカー音のマイク回り込み（エコー）**：
  - イヤホン・ヘッドホン利用時は物理的に回り込まない。スピーカーとマイクをそのまま使う場合は、Web 画面では `getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })`、Android では `AudioSource.VOICE_COMMUNICATION`（OS の `AcousticEchoCanceler`）を必ず有効にする。それでも大音量スピーカーでは自身の声を拾って割り込みが誤作動することがあるため、画面に「イヤホン推奨」と案内を添える
- **ブラウザのマイク権限と HTTPS**：
  - `getUserMedia` はセキュアコンテキスト（`https://` または同じマシンの `localhost` / `127.0.0.1`）でしか動かない（Web Push と同じ）。また音声再生がブロックされないよう、通話ボタンのクリックハンドラ内で `AudioContext` を作成・`resume()` する
- **`speech.cpp` の同時実行数**：
  - `speech serve` は合成・認識とも 1 リクエストずつ順番に処理する。同時に複数の端末から通話を開く用途は想定せず、すでに別の通話セッションが動いているときは新しい通話を `409`（「ほかの画面または端末で通話中です」）で断る
- **タブ移動・画面遷移時の後片付け**：
  - 別の Bot や設定画面へ移動するとき、またはブラウザタブを閉じるときは WebSocket とマイク取得（`MediaStreamTrack.stop()`）を確実に閉じ、OS のマイク使用中インジケーターが残らないようにする
- **API トークンの権限**：
  - 個人用 API トークンは持ち主本人と同じ権限を持つ。漏洩したときにすぐ止められるよう、端末・用途ごとに分けて発行し、設定画面から個別に失効できるようにする

## 9. 作る順番

どの段階も、そこまでで動かして確かめられる順番にする。

1. **個人用 API トークン（`api_tokens`）**：DB 移行、`OidcAuth` の Bearer 照合、`/v1/tokens` API、設定「一般」タブの発行・削除 UI
2. **core と `voice-speechcpp` アダプター**：`VoiceSettings`・`AgentVoiceConfig`・`SpeechBackend` ポート、`speech.cpp` の `/v1/models`・`/v1/audio/speech`・`/v1/realtime` クライアント（16kHz→24kHz リサンプルとオプション絞り込みを含む）、`/v1/voice/status`・`/v1/voice/test`・`/v1/voice/tts`
3. **音声設定 UI**：設定の「音声」タブ、Bot 編集画面の声設定、「試しに聴く」
4. **`VoiceSessionService` と `WS /v1/voice`**：`@hono/node-ws` 導入、文単位の先行 TTS キュー、2 段階 Barge-in（`tts.clear` → 確定時 `abort` / `steer`）、`tts.played` 同期、他 Bot 返信の自動読み上げ
5. **Web 通話 UI**：`Conversation.tsx` 右上の通話ボタン、上部中央アイコンの拡大・状態リング・操作ピル、`AudioWorklet` によるマイク送信・PCM ストリーミング再生
6. **実機通し確認とドキュメント更新**：手元の `speech.cpp`（`Irodori-TTS-v5-Small-PDD-4step` + `Haas-ja-v1.5` + `silero-vad`）での Web 通話確認、続けて `hermes-voice-assistant-mobile`（Android + Even G2 + EarFun Clip 2）の接続対応、`README.md`・`docs/api.md`・`docs/architecture.md`・`docs/setup.md` の更新

## 10. テスト

模擬 `SpeechBackend`（任意のタイミングで `speech_started`・`transcript`・PCM チャンクを流せるテスト用実装）を使って自動テストで確かめること：

- 個人用 API トークンの発行で平文が 1 度だけ返り、DB に生トークンが残らない。そのトークンで `/v1/*` と `WS /v1/voice` が通り、削除または `KARAKURI_ALLOWED_EMAILS` 除外で即 `401` になる
- Cookie 認証での `WS /v1/voice` 接続は、不正な `Origin` を `403` で弾く
- `speech.cpp` がサポートしないオプション（モデルにない `voice_caption` や `transcript_mode` など）を `/v1/models` の `options` メタデータに基づいて自動で除外し、`400` を起こさない
- `16000 Hz` 入力が `24000 Hz` に変換されて `SpeechBackend` に渡る
- LLM の全文終了を待たず、1 文目の句点が来た時点で先行して TTS 合成が始まり、`tts.segment_start` → バイナリ → `tts.segment_end` の順で届く
- AI 発話中に `speech_started` が起きると即 `tts.clear` が送られ、進行中の TTS 合成が中断される。続く認識結果が空文字なら実行中の LLM は止まらず、言葉なら `abort` されて新しい発言が処理される
- AI が道具を実行中に追加の発言が確定すると、`steer` で進行中の実行に合流する。考え中・回答中の実行への発言は、その実行を止めて終わるのを待ってから新しい実行になる（前の答えは読み上げない）。止める語（「ストップ」など）を特別扱いはしない。発言せずに止めたいときはクライアントの `input.interrupt` を使う
- 通話中の発言と応答が通常の `ChatMessage` として保存され、エージェントの `systemPrompt` と過去履歴が書き換わらない
- 1 つの通話が動いている間の 2 本目の接続が `409` で断られ、切断するとすぐに次の通話が開ける

## 11. 複数音声プロバイダーと内蔵 `chibi-runtime`（2026-12-22 拡張）

音声エンジンを単一 `speech.cpp` 固定から **音声プロバイダー（`VoiceProviderConfig[]`）＋役割別 2 軸割り当て（ASR［VAD 込み］／TTS）** へ拡張した。LLM の `/v1/providers` とは引き続き分離し、既存の `WS /v1/voice` プロトコルと旧形式 `Settings.voice` との後方互換を保つ。

### 音声プロバイダー種別
- **`speech.cpp`**（`@karakuri/voice-speechcpp`）：外部 `speech serve` サーバー。ASR + VAD のみ起動して TTS は別プロバイダーに任せるハイブリッド構成に対応。
- **`chibi`**（`@karakuri/voice-chibi`）：`chibi-runtime`（Rust/WASM）を Node.js `worker_threads` 上で内蔵実行。公式プリセット（`chibi-tts:int8` / `chibi-tts:int4`、共有 `chibi-yomi`）に加え、FT 済みカスタム `.gguf` のアップロード・URL 取り込み・手動配置（`<KARAKURI_DATA_DIR>/voice-models/chibi/custom/`）を統一モデル一覧として扱う。アップロード・URL 取り込み時は GGUF ヘッダー検証と `chibi-runtime` 実ロード検証を行い、話者一覧（`voices`）と `sampleRate` を自動抽出する。

### 追加 HTTP API

| メソッド | パス | 説明 |
|---|---|---|
| PUT | `/v1/voice/config` | `enabled` および `asr` / `tts` を更新（省略した項目は今のまま、`null` の項目は設定を外す） |
| GET | `/v1/voice/providers` | 登録済み音声プロバイダー一覧と各接続・モデル状態 |
| POST | `/v1/voice/providers` | 音声プロバイダーを追加（`speech.cpp` / `chibi`） |
| PUT | `/v1/voice/providers/:id` | 音声プロバイダー設定を更新 |
| DELETE | `/v1/voice/providers/:id` | 音声プロバイダーを削除（使用中は `409`、`?force=true` で参照解除） |
| POST | `/v1/voice/providers/probe` | 未保存の音声プロバイダー設定で接続確認・モデル一覧取得 |
| POST | `/v1/voice/providers/:id/probe` | 登録済みプロバイダーの接続確認・モデル一覧再取得 |
| GET | `/v1/voice/models` | 全プロバイダー横断の音声モデル一覧（`?task=asr\|vad\|tts\|yomi`、`?providerId=...`） |
| POST | `/v1/voice/providers/:id/models/upload` | `multipart/form-data` で FT `.gguf` モデルをアップロード（上限 100 MB、話者自動抽出） |
| POST | `/v1/voice/providers/:id/models/import-url` | 外部 URL から `.gguf` モデルを取得して登録 |
| PATCH | `/v1/voice/providers/:id/models/:modelId` | カスタムモデルの名前・話者・`yomiModelId` を更新 |
| DELETE | `/v1/voice/providers/:id/models/:modelId` | カスタムモデル（`.gguf` ファイルと Worker キャッシュ）を削除（使用中は `409`、`?force=true` で参照解除） |

`providers` を知らない古いアプリが `PUT /v1/settings` で旧形式を保存しても、登録済みのプロバイダーと割り当ては残し、`baseUrl` は認識に使っている `speech.cpp` に反映する。`speech.cpp` は各タスクのモデルを 1 つしか持たないので、モデル名はリクエストに付けない。

Bot ごとの声設定（`AgentProfile.voice`）でも `providerId` / `modelId` の上書きに対応し、Web（`apps/web`）とモバイル（`apps/mobile`）の両方で、音声プロバイダーの登録・編集・FT `.gguf` アップロードは「プロバイダー」タブ、ASR / TTS の割り当てや試聴は「音声」タブ、個別の上書きはエージェント編集画面から操作できる。

## 12. Focus mode の声の登録

設定の「音声」タブで、録音するかファイルを選んで、通話で追う声を登録できる（Web・モバイル共通）。

`speech.cpp` は、認識モデルが追う声を**起動時の `--add-voice` でしか受け取らない**（リクエストに音声を添える口も、動いている間に足す口もない）。そのため、音声は karakuri が持ち、`speech.cpp` の起動時にまとめて渡す。

1. 画面が音声をモノラル・16 bit の WAV に変換して送る。karakuri は `<KARAKURI_DATA_DIR>/focus-voices/`（既定 `~/.karakuri/focus-voices/`）に `<id>.wav` と一覧の `voices.json` を置く。リポジトリの外なのでコミットされず、エージェントのコマンドからも隠す
2. [scripts/speech-serve.sh](../scripts/speech-serve.sh) が、置いてある WAV をすべて `--add-voice <id>=<ファイル>` にして `speech serve` を起動する
3. 通話では、選んだ声の id を `/v1/audio/transcriptions` の `voice` に入れて確定文を取り直す。途中の字幕と VAD（割り込みの判定）は、Realtime に声の指定がないので全員の声に反応する

- 読めない WAV や長さの外れた WAV が 1 つでもあると `speech.cpp` が起動しなくなるので、保存する前に形式・長さ（0.5〜60 秒）・無音でないことを確かめる
- 登録と削除は `speech.cpp` を再起動するまで効かない。`/v1/models` の `voice` の選択肢と見比べて、ずれている間は画面に「再起動待ち」と出す。通話中は再起動できない
- まだ読み込まれていない声を選んでいても通話はでき、声の指定なしで聞き取る

### 準備（macOS の launchd）

`speech.cpp` のジョブの `ProgramArguments` の先頭に、`/bin/bash` と `scripts/speech-serve.sh` の絶対パスを足す（元のコマンドと引数はそのまま後ろに続ける）。画面から再起動できるようにするには、karakuri の `.env` に `KARAKURI_SPEECH_LAUNCHD_LABEL=<ジョブの Label>` を入れる。

| メソッド | パス | 説明 |
|---|---|---|
| GET | `/v1/voice/focus-voices` | 登録した声と、`speech.cpp` に反映済みか |
| POST | `/v1/voice/focus-voices` | `multipart/form-data`（`name` と WAV の `file`）で登録 |
| GET | `/v1/voice/focus-voices/:id/audio` | 登録した WAV |
| DELETE | `/v1/voice/focus-voices/:id` | 削除（選んでいた声なら、選択も外す） |
| POST | `/v1/voice/focus-voices/restart` | `speech.cpp` を再起動し、声が読み込まれるまで待つ |
