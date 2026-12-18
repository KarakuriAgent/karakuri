# 設計：チャット画面からの動的なモデル設定変更

状態：実装済み。2026-12-18

## 1. 決まったこと

- チャット画面から、エージェント本体の設定を書き換えずに **モデル（`modelId`）** と **思考の深さ（`thinkingLevel`）** を動的に変更できる
- **話題ごとのチャット（`/c/:id`, `/new`）** は **セッション単位** で永続化する（チャットを離れて戻っても、次送信するとき同じ設定が使われる）
  - 新規チャット（`/new`）では常にチャット用エージェントの既定設定が使われる。送信前に `/new` で変更した場合は、セッション作成時にそのまま保存する
- **Bot チャット（`/b/:id`）** は **その画面を開いている間だけ保持**し、別画面・別 Bot へ移動するかリロードすると既定に戻る
  - 送信単位で上書きを渡し、Bot の自律動作（予定・購読・Webhook・他 Bot からの依頼・裏の中期記憶整理）や承認の自動判定（`ApprovalJudge`）には影響しない
- 入力欄は既存の 1 行カプセル型を維持し、**入力欄の直上（左寄せ）** にコンパクトな設定ピルを置く

## 2. データモデルと API

SQLite の `sessions` / `inbox` は JSON（`doc` カラム）保存のため、DB マイグレーションは不要。

```ts
export interface ModelOverride {
  modelId?: string;
  thinkingLevel?: ThinkingLevel;
}
```

- `Session.override?: ModelOverride`（`kind: "chat"` のみ使用）
- `InboxItem.override?: ModelOverride`（Bot チャットで順番待ちになった場合も、その設定で実行する）
- `ChatMessage.meta.thinkingLevel?: ThinkingLevel`（思考オンの応答に記録し、履歴のホバー表示でモデル名と並べて確認できる）
- `UserInput` には `override` を含めず、エンジン層（`RunRequest.input`）との境界を保つ

| メソッド | パス | 変更内容 |
|---|---|---|
| POST | `/v1/sessions` | `override?: { modelId?, thinkingLevel? }` を受理（空 `{}` は `undefined` に正規化、存在しない `modelId` は 404） |
| PATCH | `/v1/sessions/:id` | `override?: { modelId?, thinkingLevel? } \| null` を受理（`null` / `{}` で既定に戻す）。`override` のみの変更では `updatedAt` を変えない |
| POST | `/v1/sessions/:id/messages` | `Session.override` の適用先が画像非対応モデルのとき、画像添付は 400 |
| POST | `/v1/bots/:id/chat/messages` | `override?: { modelId?, thinkingLevel? }` を受理。存在しない `modelId` は 404、画像非対応モデルへの画像添付は 400 を同期的に返す |

## 3. 実行時の解決と安全対策

- **別モデル間の思考ブロック除去**: 会話途中でモデルを切り替えたとき、過去ターンに含まれる別モデルの `thinking` パートは `toPiMessages()` で除外して渡す（`pi-ai` が他モデルの思考を平文 `text` に変換すると、Anthropic API 等で `reasoning_extraction` 拒否やコンテキスト汚染が起きるため）。同一モデル内の `thinking` は従来どおり維持する
- **思考レベルの丸め**: `closestThinkingLevel` を `@karakuri/core` に置き、`AgentSpecBuilder.resolve()` と画面で同じロジックを共有する。推論非対応モデルなら `"off"`、`toggle`/`template` モデルなら `"off" | "high"` へ自動で丸める
- **出力トークン上限の保護**: エージェント既定の `params.maxTokens` が切り替え先モデルの `model.maxTokens` を超える場合は、`model.maxTokens` 以下にクランプする
- **画像入力の検証**: 画面側の送信ガードに加え、サーバー側（`RunExecutor.start` / `BotService.send`）でも `!model.input.includes("image")` に対する画像添付を 400（`invalid`）で弾く
- **削除済みモデルからのフォールバック**: 通常チャットの `Session.override.modelId` や Bot の順番待ち中 `InboxItem.override.modelId` が後から設定画面で削除されていた場合、`DELETE /v1/models/:id` はブロックせず、実行時は `override` 全体を無効化してエージェント既定のモデル・思考レベルへ戻す
- **Bot チャットの実行中送信（`steering`）と承認カードの質問**:
  - 先行する `queued` のユーザー発言がなく、かつ実行中と実効の `(modelId, thinkingLevel)` が同じ送信なら従来どおり `steering` で割り込む
  - 先行する `queued` ユーザー発言があるか、実効設定が異なる送信は `steering` せず `queued` に回し、順序を保って次の実行で新しい設定を適用する
  - ツール承認カードからの質問は `BotService.ask()` 経由でインメモリ保持＋実行中の設定のまま強制 `steering` する
- **Bot チャットのコンテキスト保護**: Bot が一時的に既定と異なるモデル（例：コンテキスト長の短いローカルモデル）で実行するときは、DB の `session.context` や中期記憶を書き換える強制切り詰め（`fit`）を走らせず、その 1 回に渡すインメモリの履歴だけを `window - fixed - maxTokens - input` の範囲に収まる末尾（収まらなければ空配列）へ一時スライスする

## 4. 画面（UI）

- 入力欄の直上にモデル名・思考レベルを表示するピル（`ModelOverridePicker`）を置く
  - 既定どおりのときは控えめなグレー表示、変更中はアクセント色＋ドット（`●`）で強調する
  - モバイル幅ではモデル名のみ省略表示（`truncate`）し、思考レベル・変更ドット・矢印は常に残す
- ピルを押すと設定 UI が開き、変更は即時反映される（スマホ幅はボトムシート型の `Modal`、PC 幅は入力欄の空き領域に応じて上下に開く Portal ポップオーバー）
  - 通常チャットでは `PATCH` を直列化し、送信前に進行中の `PATCH` 完了を待つことで変更直後の送信ズレを防ぐ
  - Bot チャットでは「Bot を編集」で既定モデル・思考レベルを変えたときも一時上書きをリセットする
- 承認カードの質問入力中（`asking`）はピルを非表示にする
- 画像を添付した状態で画像非対応モデルへ切り替えた場合は、入力欄内に注意文を出して送信を止める
- 右上 `...` メニューの情報行と、アシスタント応答ホバー時のメタ情報も実効設定（オン・オフモデルの「思考 オン」表記を含む）に連動する
