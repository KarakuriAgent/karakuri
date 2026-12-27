// ─────────────────────────────────────────────────────────────
// karakuri のドメイン型。エンジン（pi など）の型はここに出さない。
// ─────────────────────────────────────────────────────────────

export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh";

/** チャット画面からのモデル設定の上書き（通常チャットはセッション単位、Bot は送信単位） */
export interface ModelOverride {
  modelId?: string;
  thinkingLevel?: ThinkingLevel;
}

/**
 * 思考の切り替え方（OpenAI 互換サーバー用）
 * effort: reasoning_effort / toggle: enable_thinking / template: chat_template_kwargs.enable_thinking
 */
export type ThinkingControl = "effort" | "toggle" | "template";

export interface ThinkingConfig {
  control: ThinkingControl;
  /** effort のときだけ。レベルごとに送る値。null は非対応。省略したレベルはその名前のまま送る（off は "none"） */
  levels?: Partial<Record<ThinkingLevel, string | null>>;
}

/** LLM の接続先 */
export interface ProviderConfig {
  id: string;
  /** ワイヤプロトコル。pi-ai の Api 名と同じ語彙（"anthropic-messages" | "openai-completions" | ...） */
  kind: string;
  baseUrl: string;
  /** 組み込みカタログ上のプロバイダー名（anthropic, openai...）。モデル取り込みに使う */
  catalog?: string;
  /** SecretStore に API キーが保存されているか（値そのものは持たない） */
  hasApiKey?: boolean;
  /** API キーを環境変数から読む場合の変数名 */
  apiKeyEnv?: string;
  headers?: Record<string, string>;
  /** discover で登録するモデルの既定値（ローカルサーバー向け） */
  modelDefaults?: Partial<Pick<ModelConfig, "contextWindow" | "maxTokens" | "reasoning" | "input" | "compat" | "thinking">>;
  /** 起動時の自動登録で作られたもの */
  autoSeeded?: boolean;
  /** このプロバイダーのモデルが使う道具を決めるプラグインの ID。あれば、Bot に選んだ道具は渡さない */
  toolsBy?: string;
}

/** 利用するモデル */
export interface ModelConfig {
  /** 内部 ID（既定は `${providerId}/${modelId}`） */
  id: string;
  providerId: string;
  /** プロバイダー側のモデル ID */
  modelId: string;
  name?: string;
  contextWindow: number;
  maxTokens: number;
  reasoning: boolean;
  /** 思考のオン・オフと強さの伝え方。あれば reasoning は常に true */
  thinking?: ThinkingConfig;
  input: ("text" | "image")[];
  /** エンジン固有の互換設定（pi-ai の compat にそのまま渡す） */
  compat?: Record<string, unknown>;
  /** 1M トークンあたりの USD。不明なら 0 */
  cost?: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

/** 道具を使う前の扱い。右ほど厳しい（auto は別の AI が、ask はユーザーが決める） */
export type ToolAction = "allow" | "auto" | "ask" | "deny";

export interface ToolCondition {
  /** 引数の名前。入れ子は "data.code" */
  arg: string;
  /** is: 一致 / like: * を使った一致 */
  op: "is" | "like";
  /** どれか 1 つに当てはまればよい */
  values: string[];
}

/** when をすべて満たしたら当てはまる */
export interface ToolRule {
  when: ToolCondition[];
  action: ToolAction;
}

export interface ToolPolicy {
  /** どの条件にも当てはまらないとき */
  action: ToolAction;
  rules: ToolRule[];
}

/** Bot が使う道具。後から増えた道具は、選ぶまで使えない */
export interface ToolBinding {
  providerId: string;
  /** 提供元での元の名前 */
  include: string[];
  /** この Bot だけの決まり（道具の名前ごと）。なければ共通に合わせる */
  policies?: Record<string, ToolPolicy>;
  /** この Bot だけの設定。形は種類ごとに違う（ToolDriver.binding） */
  settings?: Record<string, unknown>;
}

/** 道具が裏で動かしている処理 */
export interface ToolJob {
  id: string;
  /** 外のサーバーで続いている処理 */
  remote?: boolean;
  command: string;
  cwd?: string;
  status: "running" | "exited" | "timeout" | "stopped" | "failed";
  exitCode?: number;
  startedAt: string;
  endedAt?: string;
  /** 出力の末尾。一覧では省く */
  output?: string;
}

export interface ToolDefinition {
  name: string;
  label?: string;
  description: string;
  /** JSON Schema */
  inputSchema: Record<string, unknown>;
  /** 共通の決まりがないときの扱い。省略は auto */
  defaultAction?: Exclude<ToolAction, "deny">;
}

/** 道具の提供元。種類（kind）ごとの動きは ToolDriver が持つ */
export interface ToolProviderConfig {
  id: string;
  kind: string;
  name: string;
  /** false なら、どの Bot にも渡さない（選択は残る） */
  enabled: boolean;
  /** 秘密でない設定 */
  config: Record<string, unknown>;
  /** SecretStore に保存済みの秘密の名前（値は持たない） */
  secrets: string[];
  /** 最後に取得できた一覧 */
  tools: ToolDefinition[];
  /** すべての Bot に共通の決まり（道具の名前ごと） */
  policies?: Record<string, ToolPolicy>;
  /** サーバー側で変わったか、なくなった道具。ユーザーが更新するまで、前の定義を使い続ける */
  changedTools?: string[];
  /** Bot に見せる道具。省略はすべて */
  expose?: string[];
  /** 提供元に Bot のモデルを使わせるか。省略は ask */
  sampling?: "ask" | "allow" | "deny";
  /** サーバーの画面に許した通信先 */
  appDomains?: string[];
  /** 最後に取得を試した結果 */
  check?: { at: string; error?: string };
}

/** まだ・済み・切れた */
export interface ToolLogin {
  state: "none" | "ok" | "required";
}
export type LoginFailure = "denied" | "expired" | "failed";

/** 提供元が用意した定型文。人が選んで、自分の発言として送る */
export interface ToolPrompt {
  name: string;
  label?: string;
  description?: string;
  args: { name: string; description?: string; required: boolean }[];
}

export interface ToolPromptResult {
  text: string;
  images: { mimeType: string; data: string }[];
}

/** 提供元が送ってきたログ */
export interface ToolLogLine {
  at: string;
  level: string;
  text: string;
}

/** API で返す形 */
export type ToolProviderView = Omit<ToolProviderConfig, "tools"> & {
  /** システムの道具。削除はできず、無効にはできる */
  system: boolean;
  /** ログインが要る設定のときだけ */
  login?: ToolLogin;
  /** 定型文とログを見られる種類か。サーバーが用意しているとは限らない */
  prompts?: boolean;
  /** スキルの取り込みに対応する種類か */
  skills?: boolean;
  logs?: boolean;
  tools: (ToolDefinition & { /** モデルに見せる名前 */ callName: string; /** 定義の長さの見積もり */ tokens: number; /** Bot の設定や会話が前提で、プラグインからは呼べない */ agentOnly?: boolean })[];
};

/** 設定画面の入力欄 */
export interface ToolField {
  name: string;
  label: string;
  /** list は文字列の配列。画面では 1 行に 1 つ */
  type: "text" | "url" | "number" | "boolean" | "secret" | "select" | "list";
  /** secret を複数行で入力する */
  multiline?: boolean;
  /** 画面に出ているときだけ必須 */
  required?: boolean;
  hint?: string;
  /** select の選択肢 */
  options?: { value: string; label: string }[];
  /** ほかの項目がこの値のときだけ画面に出す */
  when?: { field: string; value: string | string[] };
}

/**
 * chat: /v1/sessions で使うチャット用。常に 1 体だけ
 * bot:  継続する 1 本の会話（Bot Chat）を持ち、ほかの Bot とやりとりできる
 */
export type AgentKind = "chat" | "bot";

/** エージェント定義 */
export interface AgentProfile {
  id: string;
  kind: AgentKind;
  name: string;
  /** アイコン（data URL）。color は吹き出しに使う色。なければ画面側で画像から決める */
  avatar?: { image: string; color?: string };
  /** ほかの Bot に見せる役割の説明 */
  description?: string;
  /** ほかの Bot との送受信（既定は有効。kind が bot のときだけ意味を持つ） */
  messaging?: boolean;
  /** 所属するグループ。kind が bot なら必ずある */
  groupId?: string;
  /** 返信・失敗・途中の質問を端末に通知する（既定は有効）。承認待ちは、false でも通知する */
  notify?: boolean;
  /** このエージェントだけの声設定（省略時は全体の Settings.voice.tts に従う） */
  voice?: AgentVoiceConfig;
  modelId: string;
  thinkingLevel: ThinkingLevel;
  systemPrompt: string;
  params?: { temperature?: number; maxTokens?: number };
  /** 1 回の実行でモデルが応答できる回数。省略は DEFAULT_MAX_TURNS、0 は制限なし */
  maxTurns?: number;
  tools: ToolBinding[];
  /** 自動判定のうち、このエージェントだけの設定。共通の設定（Settings.approvalJudge）に重ねる */
  approvalJudge?: AgentJudgeSettings;
  skills: string[];
}

/** エージェントが応答回数の上限を決めていないときの値 */
export const DEFAULT_MAX_TURNS = 50;

/** エージェントの応答回数の上限。undefined は制限なし */
export const maxTurnsOf = (a: Pick<AgentProfile, "maxTurns">): number | undefined => (a.maxTurns === undefined ? DEFAULT_MAX_TURNS : a.maxTurns || undefined);

export interface AgentJudgeSettings {
  /** 省略は共通の設定に合わせる。null は、共通の設定に関わらず、このエージェントと同じモデル */
  modelId?: string | null;
  /** 共通の目安と一緒に渡す。食い違うときは、こちらを優先する */
  guide?: string;
}

/** Bot のグループ。Bot がやりとりできるのは、同じグループの中だけ */
export interface BotGroup {
  id: string;
  name: string;
  /** 小さい順に並べる */
  order: number;
  /** このグループのメインの Bot。左メニューの上に並べる。メイングループでは使わない（Settings.mainBotId に持つ） */
  leadBotId?: string;
  createdAt: string;
}

/** Bot がグループの中で共有したファイル。1 つにつきフォルダ 1 つ（docs/shared-folder.md） */
export interface Share {
  id: string;
  groupId: string;
  /** 共有した Bot */
  ownerId: string;
  /** 相手の Bot。null はグループの全員 */
  to: string[] | null;
  access: "read" | "write";
  /** グループの共有フォルダからの相対パス */
  folder: string;
  createdAt: string;
}

/** 最初からあり、削除できないグループ */
export const MAIN_GROUP_ID = "main";

export type VoiceProviderKind = "speech.cpp" | "chibi";

export interface SpeechCppVoiceProviderConfig {
  id: string;
  name: string;
  kind: "speech.cpp";
  /** 既定は "http://127.0.0.1:8080" */
  baseUrl: string;
  autoSeeded?: boolean;
}

export interface ChibiVoiceProviderConfig {
  id: string;
  name: string;
  kind: "chibi";
  /** 公式プリセットの既定量子化（既定 "int8"） */
  defaultQuant?: "int8" | "int4";
  /** 共有する chibi-yomi モデル ID（省略時は公式標準の chibi-yomi） */
  yomiModelId?: string;
  autoSeeded?: boolean;
}

export type VoiceProviderConfig = SpeechCppVoiceProviderConfig | ChibiVoiceProviderConfig;

export type VoiceModelTask = "asr" | "vad" | "tts" | "yomi";

export interface VoiceModelDescriptor {
  /** 内部一意 ID（`${providerId}/${modelId}`） */
  id: string;
  providerId: string;
  modelId: string;
  name: string;
  task: VoiceModelTask;
  source: "remote" | "builtin" | "uploaded" | "url" | "local";
  sampleRate?: number;
  architecture?: string;
  version?: string;
  /** TTS の話者一覧（または ASR の focusVoice 候補） */
  voices?: string[];
  /** 対応オプション名（"voice_caption", "speed", "transcript_mode", "keywords" 等） */
  options?: string[];
  fileSizeBytes?: number;
  sha256?: string;
  sourceUrl?: string;
  yomiModelId?: string;
  createdAt?: string;
}

export interface VoiceCapabilities {
  serverVad: boolean;
  transcriptMode: boolean;
  focusVoice: boolean;
  voiceCaption: boolean;
  instructions: boolean;
  speed: boolean;
  keywords: boolean;
  /** 選択中の TTS モデルが Irodori-TTS v5 の表現タグ（`[...]`・`<soft>` 等）に対応しているか */
  irodoriV5Tags?: boolean;
}

export interface VoiceProviderStatus {
  provider: VoiceProviderConfig;
  connected: boolean;
  models: VoiceModelDescriptor[];
  capabilities: VoiceCapabilities;
  error?: string;
}

export interface VoiceSettings {
  enabled: boolean;
  /** 登録済みの音声プロバイダー一覧 */
  providers?: VoiceProviderConfig[];
  /** 旧形式互換（単一 speech.cpp 指定）。読み込み時は providers に正規化される */
  kind?: "speech.cpp";
  /** 旧形式互換（既定は "http://127.0.0.1:8080"） */
  baseUrl?: string;
  asr: {
    /** 音声認識に使う音声プロバイダー ID */
    providerId?: string;
    /** 音声認識モデル ID（省略時はプロバイダー既定の ASR モデル） */
    modelId?: string;
    /** 常に true。発話の区切りはサーバー側の VAD だけが決めるので、切ると発言が確定しない（旧形式との互換のために残す） */
    vadEnabled?: boolean;
    /** 発話終わりとみなす無音時間（ms）。既定 500 */
    silenceDurationMs?: number;
    /** VAD の発話判定しきい値（0〜1）。既定 0.5 */
    threshold?: number;
    /** Haas v1.5 対応時のみ: verbatim（そのまま） / intended（フィラー・言い直し整形） */
    transcriptMode?: "verbatim" | "intended";
    /** Haas v1.5 の Focus mode で追う声紋名 */
    focusVoice?: string;
    /** 登録済み Bot の名前を自動で認識のカスタム語彙（keywords）に渡すか。既定 true */
    autoBotKeywords?: boolean;
    /** 追加のカスタム語彙 */
    customKeywords?: string[];
  };
  tts: {
    /** 音声合成に使う音声プロバイダー ID */
    providerId?: string;
    /** 音声合成モデル ID（省略時はプロバイダー既定の TTS モデル） */
    modelId?: string;
    /** 声の名前（--add-voice の名前、話者名、または "none"） */
    voice: string;
    /** Irodori v5 等の声質指定 */
    voiceCaption?: string;
    /** 話し方の指示 */
    instructions?: string;
    /** 話速（既定 1.0） */
    speed?: number;
  };
}

/** 項目ごとの変更。省略は今のまま、null は設定を外す */
export type ClearablePatch<T> = { [K in keyof T]?: T[K] | null };

export interface VoiceConfigPatch {
  enabled?: boolean;
  asr?: ClearablePatch<VoiceSettings["asr"]>;
  tts?: ClearablePatch<VoiceSettings["tts"]>;
}

/** 画面から登録した、Focus mode で追う声 */
export interface FocusVoice {
  /** speech.cpp に渡す声の名前（asr.focusVoice に入れる値） */
  id: string;
  name: string;
  durationSeconds: number;
  createdAt: string;
}

export interface FocusVoicesState {
  /** loaded は、動いている speech.cpp が読み込み済みか */
  voices: (FocusVoice & { loaded: boolean })[];
  /** 画面から登録したもの以外で、speech.cpp が起動時に読み込んだ声の名前 */
  otherVoices: string[];
  /** 認識サーバーにつながっているか。つながらない間は、読み込み済みか分からない */
  connected: boolean;
  /** 登録・削除が、動いている speech.cpp にまだ反映されていない */
  restartRequired: boolean;
  /** karakuri から speech.cpp を再起動できる（KARAKURI_SPEECH_LAUNCHD_LABEL がある） */
  canRestart: boolean;
}

export interface AgentVoiceConfig {
  providerId?: string;
  modelId?: string;
  voice?: string;
  voiceCaption?: string;
  instructions?: string;
  speed?: number;
}

export interface ApiTokenView {
  id: string;
  label: string;
  email: string;
  createdAt: string;
  lastUsedAt?: string;
}

export interface VoiceModelSummary {
  id: string;
  name: string;
  sampleRate?: number;
  architecture?: string;
  version?: string;
}

export interface VoiceStatus {
  enabled: boolean;
  /** 通話に使える状態か（ASR・TTS ともに接続済み） */
  connected: boolean;
  /** 互換用（ASR または先頭 speech.cpp の種別） */
  kind: VoiceProviderKind;
  /** 互換用（ASR または先頭 speech.cpp の URL） */
  baseUrl: string;
  asrConnected?: boolean;
  ttsConnected?: boolean;
  asrProviderId?: string;
  ttsProviderId?: string;
  models?: {
    tts?: VoiceModelSummary;
    asr?: VoiceModelSummary;
    vad?: VoiceModelSummary;
  };
  voices: string[];
  capabilities: VoiceCapabilities;
  providers?: VoiceProviderStatus[];
  availableModels?: VoiceModelDescriptor[];
  error?: string;
}

export type VoiceClientEvent =
  | {
      type: "session.start";
      target: { kind: "bot"; botId: string } | { kind: "chat"; sessionId?: string };
      inputSampleRate: 16000 | 24000;
      preferredOutputSampleRate?: 24000 | 48000;
      override?: ModelOverride;
      handsFree?: boolean;
      silenceTimeoutSeconds?: number;
    }
  | { type: "tts.played"; segmentId: number }
  | { type: "tts.playback_finished"; segmentId: number }
  | { type: "input.mute"; muted: boolean }
  | { type: "input.interrupt" }
  /** 通話中に聞いている承認への答え（画面のボタン）。登録の候補は選べない */
  | { type: "approval.decide"; approvalId: string; decision: "approve" | "deny" }
  | { type: "session.stop" };

/** 通話中に声で聞いている承認。画面には承認・拒否のボタンだけを出す */
export interface VoiceApprovalPrompt {
  id: string;
  agentName: string;
  tool: string;
  /** 道具の表示名 */
  label?: string;
  /** 読み上げた内容（目的・理由など） */
  detail?: string;
  expiresAt: string;
}

export type VoiceServerEvent =
  | {
      type: "session.ready";
      sessionId: string;
      agentId: string;
      agentName: string;
      inputSampleRate: 16000 | 24000;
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
  | { type: "approval.prompt"; approval: VoiceApprovalPrompt }
  | { type: "approval.closed"; approvalId: string; status: Exclude<ToolApproval["status"], "pending"> }
  | { type: "session.ended"; reason: "user" | "farewell" | "silence_timeout" | "error"; message?: string }
  | { type: "error"; code: string; message: string };

export interface Settings {
  /** 開いた直後に会話を表示する Bot。メイングループの中から選ぶ */
  mainBotId?: string;
  /** チャット用エージェントの ID（保存はせず、読み出し時に埋める） */
  defaultAgentId?: string;
  /** 自動登録済みのローカルプロバイダー（削除後に再登録しないため） */
  seededProviders?: string[];
  /** ローカル speech.cpp の自動検出を済ませたか */
  seededVoice?: boolean;
  /** モデルに渡す日時のタイムゾーン（IANA 名）。既定はサーバーのもの */
  timezone?: string;
  /** 自動判定。modelId を省略すると、呼び出した Bot と同じモデルを使う */
  approvalJudge?: { modelId?: string; guide?: string };
  /** 音声対話モードの全体設定 */
  voice?: VoiceSettings;
}

export interface Session {
  id: string;
  /** bot は Bot Chat（Bot ごとに 1 本だけ） */
  kind: AgentKind;
  agentId: string;
  title?: string;
  /** 話題ごとのチャット（kind: "chat"）だけ。エージェントの既定を上書きするモデル設定 */
  override?: ModelOverride;
  /** 話題ごとのチャットだけ。人に見られたくないチャットの印。左メニューでは、表示を切り替えたときだけ出す */
  nsfw?: boolean;
  /**
   * モデルに渡す会話の先頭（それより前も DB には残る）。Bot Chat は切り詰め、チャットは compact で決める。
   * summary はチャットだけ。先頭より前を置き換えた要約
   */
  context?: { startMessageId: string; trimmedAt: string; summary?: string };
  /** Bot Chat だけ。新着の対象になる最後の実行（ほかの Bot からの依頼と、ユーザーが止めたものは含めない） */
  lastRun?: { runId?: string; status: "completed" | "failed"; endedAt: string; error?: string };
  /** Bot Chat だけ。答えを待っているカードの付いたメッセージの ID */
  waitingCards?: string[];
  /** Bot Chat だけ。ユーザーが最後に読んだ日時 */
  readAt?: string;
  createdAt: string;
  updatedAt: string;
}

/** 道具の結果に残す、承認や禁止の印。blocked は設定で禁止、auto-* は AI の判定 */
export interface ApprovalMark {
  status: "approved" | "denied" | "questioned" | "expired" | "cancelled" | "blocked" | "auto-approved" | "auto-denied";
  /** 拒否や判定の理由 */
  note?: string;
}

/** 承認のカードに出す、AI の要約。間違うことがある */
export type ApprovalSummary = { purpose: string; effect: string; caution?: string } | { error: string };

/** 「今後許可・今後拒否」で登録する内容。policy はその道具の既定の扱い、settings は道具の種類ごとに違う */
export type RememberChange = { policy: ToolAction } | { settings: unknown };
export interface RememberOption {
  label: string;
  change: RememberChange;
}

/** ユーザーの承認を待つ道具の呼び出し */
export interface ToolApproval {
  id: string;
  agentId: string;
  sessionId: string;
  runId: string;
  callId: string;
  /** モデルに見せる名前 */
  tool: string;
  /** 許可すると、この内容のまま実行する */
  args: unknown;
  /** 承認が必要になった理由（道具の側で見つけたもの） */
  reasons?: string[];
  origin?: { providerId: string; tool: string };
  /** プラグインからの呼び出し。Bot の実行とは関係がなく、runId と callId はどの実行にも当たらない */
  source?: { pluginId: string; name: string };
  /** まだなければ、作っている途中 */
  summary?: ApprovalSummary;
  /** 登録できる候補。空なら、登録しても次も承認になる */
  remember?: { allow: RememberOption[]; deny: RememberOption[] };
  /** questioned は、ユーザーが質問したので実行しなかったもの */
  status: "pending" | "approved" | "denied" | "questioned" | "expired" | "cancelled";
  note?: string;
  createdAt: string;
  expiresAt: string;
  decidedAt?: string;
}

/** 外のサーバーのリソースを見張り、変わったら Bot を動かす */
/** 外のサーバーで続いている処理 */
export interface RemoteTask {
  id: string;
  agentId: string;
  sessionId: string;
  callId: string;
  providerId: string;
  tool: string;
  label: string;
  /** サーバーの側の番号。形は種類ごとに違う */
  ref: string;
  status: "running" | "done" | "failed" | "stopped" | "expired";
  result?: string;
  /** Bot に届けたか、届けなくてよい */
  delivered?: boolean;
  createdAt: string;
  expiresAt: string;
  endedAt?: string;
}

export interface Subscription {
  id: string;
  agentId: string;
  providerId: string;
  enabled: boolean;
  uri: string;
  /** 変わったらどうするか */
  instruction: string;
  createdAt: string;
}
export interface SubscriptionStatus {
  /** off は、設定のために見張れない */
  state: "watching" | "connecting" | "off";
  /** この状態になった日時。watching なら、これより前の変更は見落としているかもしれない */
  at?: string;
  /** 前に切れた日時 */
  lostAt?: string;
  error?: string;
}
/** status は、サーバーが動いている間だけ覚えている */
export type SubscriptionView = Subscription & { status?: SubscriptionStatus };

/** once の at は時差つきの日時。cron は 5 項目で、timezone の省略は Settings.timezone に従う */
export type ScheduleWhen = { type: "once"; at: string } | { type: "cron"; expr: string; timezone?: string };

/** 先に動かすスクリプト。Bot のコマンド実行の設定で動く */
export interface ScheduleScript {
  command: string;
  cwd?: string;
  timeoutSeconds?: number;
}

/** 予定。決めた時刻に Bot を動かす */
export interface Schedule {
  id: string;
  agentId: string;
  name: string;
  enabled: boolean;
  when: ScheduleWhen;
  /** 時刻が来たらどうするか */
  instruction: string;
  /** bot は、Bot が書いてユーザーがまだ認めていない。自動判定で、ユーザーの許可として扱わない */
  instructionBy: "user" | "bot";
  script?: ScheduleScript;
  /** この予定で動いている Bot が、1 回だけの予定を登録できる。変えられるのはユーザーだけ */
  canAddOnce?: boolean;
  /** スクリプトの失敗が続いている */
  failing?: boolean;
  /** 停止中と、終わった 1 回だけの予定にはない */
  nextRunAt?: string;
  /** 1 回だけの予定が動いた日時 */
  endedAt?: string;
  createdAt: string;
}

export interface ScheduleRun {
  id: string;
  scheduleId: string;
  agentId: string;
  trigger: "time" | "manual";
  /** 本来の日時 */
  dueAt: string;
  startedAt: string;
  endedAt?: string;
  /** quiet は、スクリプトが Bot を起こさなかった。delivered の後のことは受信箱にある */
  status: "script" | "delivering" | "delivered" | "quiet" | "skipped" | "failed";
  reason?: string;
  /** 続けて同じ結果だった回数。1 回なら省く */
  times?: number;
  script?: { exitCode?: number; output: string; stderr?: string; durationMs: number };
  /** 受信箱に入れるときの ID。先に決めておき、2 度入れない */
  inboxId: string;
}

/** 受信箱に入れた後の様子 */
export interface ScheduleOutcome {
  status: InboxItem["status"];
  runId?: string;
  error?: string;
  /** 知らせることがなく、黙って終えた */
  silent?: true;
}
export type ScheduleRunView = ScheduleRun & { outcome?: ScheduleOutcome; /** Bot の最後の発言 */ reply?: string };
/** problem は、今の設定では動かせない理由 */
export type ScheduleView = Schedule & { problem?: string; lastRun?: ScheduleRunView };

/** 質問の項目 1 つ */
export type QuestionField = { name: string; label: string; description?: string; required: boolean } & (
  | { type: "text"; format?: "email" | "uri" | "date" | "date-time"; minLength?: number; maxLength?: number; default?: string }
  | { type: "number"; integer: boolean; min?: number; max?: number; default?: number }
  | { type: "boolean"; default?: boolean }
  | { type: "select"; options: { value: string; label: string }[]; default?: string }
  | { type: "multi"; options: { value: string; label: string }[]; minItems?: number; maxItems?: number; default?: string[] }
);

/** form は入力、url はそのページでの操作、model は Bot のモデルを使ってよいか */
export type QuestionRequest =
  | { type: "form"; message: string; fields: QuestionField[] }
  | { type: "url"; message: string; url: string }
  | { type: "model"; system?: string; text: string; images?: { mimeType: string; data: string }[] };

/** 道具の結果に残す、途中の質問とその結果 */
export interface QuestionRecord {
  /** 聞いた提供元の名前 */
  from: string;
  type: QuestionRequest["type"];
  /** 質問の文。model にはない */
  message?: string;
  /** url のとき、開くページのホスト名 */
  host?: string;
  askedAt: string;
  endedAt?: string;
  /** declined は「答えない」、cancelled は中断や再起動 */
  result: "answered" | "declined" | "expired" | "cancelled";
  /** 選んだもの。入力した文字や数は残さず、value を付けない */
  answers?: { label: string; value?: string }[];
}

/** 答えを待っている質問の控え。待っている間に再起動したとき、会話に記録を残すためだけに使う */
export interface OpenQuestion {
  id: string;
  sessionId: string;
  runId: string;
  callId: string;
  record: QuestionRecord;
}

/** 道具の途中で、ユーザーの答えを待っている質問。答えの中身は保存しない */
export interface ToolQuestion {
  id: string;
  agentId: string;
  sessionId: string;
  runId: string;
  callId: string;
  providerId: string;
  /** 聞いている提供元の名前 */
  from: string;
  /** 実行が終わった後に、裏で待っている処理からの質問。runId は処理の ID */
  background?: boolean;
  request: QuestionRequest;
  createdAt: string;
  expiresAt: string;
}

export type QuestionAnswer = { action: "accept"; values?: Record<string, unknown> } | { action: "decline" } | { action: "cancel" };

/** 提供元がモデルに頼む文章 */
export interface ModelRequest {
  system?: string;
  messages: { role: "user" | "assistant"; text: string; images?: { mimeType: string; data: string }[] }[];
  maxTokens: number;
}
export interface ModelReply {
  text: string;
  model: string;
  truncated: boolean;
}

// ── メッセージ ──────────────────────────────────────────────

export type Part =
  | { type: "text"; text: string }
  | { type: "image"; mimeType: string; data: string; /** 道具から参照するための ID（ToolFile）。前からある画像にはない */ id?: string }
  | { type: "thinking"; text: string }
  | { type: "toolCall"; callId: string; name: string; args: unknown }
  | { type: "toolResult"; callId: string; name: string; content: Part[]; isError: boolean; /** 切り詰めた結果の全文（モデルには渡していない） */ fullOutputId?: string; /** サーバーが用意した画面（モデルには渡していない） */ appId?: string; /** 部品で描く結果（モデルには渡していない） */ ui?: UiPage; /** 道具が作ったファイル（画像など）。中身は ToolFile にある */ files?: ToolFileRef[]; /** 決まりによる扱い */ approval?: ApprovalMark; /** 途中でユーザーに聞いたこと */ asked?: QuestionRecord[] };

export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  costUsd: number;
}

/**
 * 自動の知らせに添える「黙って終えてよい」の決まり。モデルに渡すときに文にする。
 * 届いたときの報告先（グループのメインの Bot）を持ち、後で名前やメインが変わっても同じ文字列で描き直す
 */
export interface SilenceGuide {
  reportTo?: { id: string; name: string };
}

/** role: "user" のメッセージを書いた相手 */
export type MessageAuthor =
  | { type: "user" }
  | { type: "agent"; agentId: string; name: string; /** 依頼への返信か */ reply: boolean; /** 返信を待っているか */ expectsReply?: boolean }
  /**
   * 外のサーバーからの知らせと、予定・プラグインのイベント。購読の分には subscriptionId、続いていた処理の分には taskId、予定の分には scheduleId、プラグインの分には pluginId がある。
   * instruction は前もって書かれた指示で、instructionBy が bot・plugin でなければユーザーが書いたもの
   */
  | { type: "event"; providerId?: string; pluginId?: string; name: string; subscriptionId?: string; instruction?: string; taskId?: string; scheduleId?: string; instructionBy?: "user" | "bot" | "plugin"; silence?: SilenceGuide }
  /** 外部チャット窓口（プラグイン）から届いたメッセージ */
  | { type: "channel"; pluginId: string; channelId: string; senderId: string; senderName?: string; name: string };

/**
 * 実行のきっかけ（連鎖のはじめの相手）の種類。道具が、ユーザーが始めた実行かを見分けるために使う。
 * user：本人の発言（本人の発言から始まり、ほかの Bot に頼んだ先も含む）／schedule：本人の予定／plugin：プラグインの知らせ／event：外のサーバーからの知らせ／channel：外部チャット窓口／bot：ほかの Bot
 */
export type RunOrigin = "user" | "schedule" | "plugin" | "event" | "channel" | "bot";

/** 音声通話の決まりの種類。irodori-v5 は Irodori-TTS v5 の表現タグ規約を足したもの */
export type VoiceGuideKind = "basic" | "irodori-v5";

export interface ChatMessage {
  id: string;
  sessionId: string;
  role: "user" | "assistant" | "tool";
  /** 省略時はユーザー。role が assistant で event のものは、プラグインが Bot の発言として足した文（isPosted） */
  author?: MessageAuthor;
  parts: Part[];
  meta: {
    runId?: string;
    modelId?: string;
    thinkingLevel?: ThinkingLevel;
    usage?: Usage;
    stopReason?: string;
    error?: string;
    /** 音声通話モードでのユーザー発言か */
    voice?: boolean;
    /** 通話の最初の発言に添えた音声通話の決まり（モデルに渡すとき <voice-guide> として描き直す） */
    voiceGuide?: VoiceGuideKind;
    /** 画面タイムライン表示用の通話開始・終了レコード（モデルや記憶には渡さない） */
    call?: { event: "started" } | { event: "ended"; durationSeconds: number };
    /** プラグインが発言に添えたカード（モデルや記憶には渡さない） */
    card?: MessageCard;
    /** プラグインが足した、システムのお知らせ。新着と通知の対象にしない（モデルや記憶には渡さない） */
    notice?: true;
    /** プラグインが、実行の途中に足した発言。道具の呼び出しと結果の間に入りうるので、モデルや記憶には渡さない */
    aside?: true;
    /** 知らせることがなく、黙って終えた返事。画面・記憶・検索に出さない（モデルには、会話の続きとして渡す） */
    silent?: true;
    /** 文の後に、黙って終える合図があった返事。会話には出すが、新着と通知の対象にしない */
    quiet?: true;
    /** 相手（Bot や、つないだ先のアシスタント）が付けた絵文字。画面に出すだけで、モデルには渡さない */
    reactions?: string[];
    /** 古い部分を置き換えた要約（チャットの compact）。モデルに渡すときだけ作り、保存しない */
    compacted?: true;
  };
  /** エンジン固有の元データ。同じエンジンなら完全に復元できるよう保持する */
  native?: { engine: string; payload: unknown };
  createdAt: string;
  /** karakuri が受け取った日時。順番待ちなどで createdAt とずれる。省略時は createdAt */
  receivedAt?: string;
  /** 長期記憶から自動で探して、このメッセージに添えた記録（role: "user" だけ）。一度添えたら変えない（キャッシュのため） */
  recall?: string;
}

/** 会話に送る画像。id は、道具から参照できるように保存したときに付く */
export interface InputImage {
  mimeType: string;
  data: string;
  id?: string;
}

export interface UserInput {
  text: string;
  images?: InputImage[];
}

// ── 受信箱（Bot Chat に届いたメッセージ） ───────────────────

export interface InboxItem {
  id: string;
  /** 宛先の Bot */
  agentId: string;
  author: MessageAuthor;
  text: string;
  /** 処理が終わったら捨てる（本体は ChatMessage 側に残る） */
  images?: InputImage[];
  /** Bot Chat で一時的に指定したモデル設定 */
  override?: ModelOverride;
  /** 音声通話からの発言か */
  voice?: boolean;
  /** 選択肢を押した答え。押したカードはもう閉じてあるので、ほかの選択肢は閉じない */
  choice?: true;
  status: "queued" | "running" | "done" | "failed";
  /** 最終回答を送信元の Bot に返すか */
  expectsReply: boolean;
  /** 発端になったメッセージの ID。Bot 同士のやりとりの総数をこの単位で制限する */
  chainId: string;
  runId?: string;
  error?: string;
  /** 知らせることがなく、黙って終えた */
  silent?: true;
  createdAt: string;
}

// ── 中期記憶（Bot が今やっていること） ─────────────────────

export interface MemoryItem {
  id: string;
  agentId: string;
  text: string;
  /** 日付だけなら YYYY-MM-DD、時刻があれば時差つきの YYYY-MM-DDTHH:mm+09:00 */
  due?: string;
  /** 根拠の引用。ユーザーが足した項目では空 */
  quote: string;
  sourceMessageId?: string;
  status: "active" | "archived";
  archivedReason?: "done" | "stale" | "overflow" | "user" | "reset" | "restored";
  /** ユーザーが最後に編集した日時 */
  editedAt?: string;
  /** 最後に根拠が確認できた日時 */
  confirmedAt: string;
  /** 続けて話題に出なかった更新の回数 */
  missedUpdates: number;
  createdAt: string;
}

export interface MemoryOp {
  op: "add" | "update" | "remove";
  id?: string;
  text?: string;
  due?: string | null;
  quote: string;
}

export interface RejectedMemoryOp {
  /** モデルが出したまま */
  op: unknown;
  reason: string;
}

/** 記憶の更新の記録 */
export interface MemoryRevision {
  id: string;
  agentId: string;
  trigger: "auto" | "forced" | "manual" | "restore";
  status: "applied" | "failed";
  error?: string;
  accepted: MemoryOp[];
  rejected: RejectedMemoryOp[];
  /** 更新前の項目（restore で戻す先） */
  before: MemoryItem[];
  durationMs: number;
  createdAt: string;
}

/** 切り詰めた結果の全文。画面で読むためだけに残す */
/** サーバーの画面が宣言した通信先 */
export interface AppDomains {
  connect: string[];
  resource: string[];
  frame: string[];
}

/** 外のサーバーが用意した画面と、それを描くもの。呼び出したときのまま残す */
export interface AppViewData {
  title: string;
  html: string;
  domains: AppDomains;
  args: unknown;
  /** サーバーが返した結果そのもの */
  result: unknown;
  /** 道具の定義そのもの */
  definition: unknown;
}
export interface AppView extends AppViewData {
  id: string;
  sessionId: string;
  agentId: string;
  providerId: string;
  createdAt: string;
}

export interface ToolOutput {
  id: string;
  sessionId: string;
  text: string;
  createdAt: string;
}

/** 道具が作ったファイル（生成した画像など）。会話の履歴を重くしないよう、別に置く */
export interface ToolFile {
  id: string;
  sessionId: string;
  name: string;
  mimeType: string;
  data: Uint8Array;
  createdAt: string;
}
export type ToolFileRef = Pick<ToolFile, "id" | "name" | "mimeType">;

// ── 実行イベント ────────────────────────────────────────────

export type RunEvent =
  | { type: "run.started"; runId: string; sessionId: string; userMessage: ChatMessage }
  /** 実行中に届いた追加のメッセージが会話に入った */
  | { type: "message.injected"; runId: string; inboxId: string; message: ChatMessage }
  | { type: "message.started"; runId: string; messageId: string; role: "assistant" }
  | { type: "text.delta"; runId: string; messageId: string; delta: string }
  | { type: "thinking.delta"; runId: string; messageId: string; delta: string }
  | { type: "tool.started"; runId: string; callId: string; name: string; args: unknown }
  | { type: "tool.updated"; runId: string; callId: string; partial: { content: Part[] } }
  | { type: "tool.completed"; runId: string; callId: string; result: { content: Part[] }; isError: boolean; approval?: ApprovalMark; asked?: QuestionRecord[] }
  | { type: "approval.requested"; runId: string; approval: ToolApproval }
  | { type: "approval.updated"; runId: string; approval: ToolApproval }
  | { type: "approval.resolved"; runId: string; approval: ToolApproval }
  | { type: "question.asked"; runId: string; question: ToolQuestion }
  | { type: "question.resolved"; runId: string; questionId: string }
  | { type: "message.completed"; runId: string; message: ChatMessage }
  /** 会話のメッセージに添えたカードかリアクションが変わった */
  | { type: "message.updated"; runId: string; message: ChatMessage }
  /** 会話が長くなったので、古い部分を要約している（チャットだけ） */
  | { type: "context.compacting"; runId: string }
  /** 要約が終わった。startMessageId より前を summary に置き換えた。summary がなければ要約できず、古い道具の結果を省いて続けた */
  | { type: "context.compacted"; runId: string; startMessageId?: string; summary?: string }
  | { type: "run.completed"; runId: string; usage: Usage }
  | { type: "run.failed"; runId: string; error: string; aborted?: boolean };

export type RunEventType = RunEvent["type"];

/** 通知を受け取る端末 */
export interface PushDevice {
  id: string;
  /** 宛先。API では返さない */
  target: PushTarget;
  /** 登録した人 */
  email?: string;
  label: string;
  createdAt: string;
  lastError?: { at: string; message: string };
}
export interface WebPushTarget {
  kind: "web";
  endpoint: string;
  keys: { p256dh: string; auth: string };
  /** 登録した画面の URL。通知で開く先に使う */
  origin: string;
}
/** プラグインなどが追加する通知先 */
export interface CustomPushTarget {
  kind: string;
  [key: string]: unknown;
}
export type PushTarget = WebPushTarget | CustomPushTarget;
export type PushDeviceView = Omit<PushDevice, "target" | "email">;

/** プラグイン専用 KVS の 1 項目 */
export interface PluginKvEntry {
  key: string;
  value: unknown;
  updatedAt: string;
}

/** 一覧に出す Bot の状態 */
export interface BotState {
  unread: boolean;
  running: boolean;
  /** 順番待ちの件数 */
  waiting: number;
  /** まだ読んでいない失敗 */
  error?: string;
  /** 答えを待っているカードがある */
  asking?: true;
}

/** 全チャット共通のイベント（GET /v1/events） */
export type ServerEvent =
  | { sessionId: string; agentId: string; event: RunEvent }
  | { agentId: string; event: { type: "inbox.updated"; item: InboxItem } }
  | { agentId: string; event: { type: "bot.state"; state: BotState } }
  | { agentId: string; event: { type: "chat.reset"; sessionId: string } }
  /** 会話（話題ごとのチャットか、Bot の削除に伴う Bot Chat）を消した */
  | { agentId: string; event: { type: "session.deleted"; sessionId: string } }
  /** 音声通話の開始・終了を会話履歴に追加した */
  | { agentId: string; event: { type: "call.marker"; sessionId: string; message: ChatMessage } }
  /** プラグインが Bot の発言を足した */
  | { agentId: string; event: { type: "message.posted"; sessionId: string; message: ChatMessage } }
  /** プラグインが、足した発言を書き換えた・消した。選択肢に答えたとき、リアクションが変わったときも */
  | { agentId: string; event: { type: "message.updated"; sessionId: string; message: ChatMessage } }
  | { agentId: string; event: { type: "message.removed"; sessionId: string; messageId: string } }
  | { agentId: string; event: { type: "memory.updating" } }
  | { agentId: string; event: { type: "memory.updated"; revisionId?: string } }
  | { agentId: string; event: { type: "memory.failed"; error: string } }
  /** プラグインの部品で作る画面が変わった。開いている画面は読み直す */
  | { agentId?: undefined; event: { type: "plugin.page.changed"; pluginId: string; pageId: string } };

export const emptyUsage = (): Usage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, costUsd: 0 });

export const addUsage = (a: Usage, b: Usage): Usage => ({
  input: a.input + b.input,
  output: a.output + b.output,
  cacheRead: a.cacheRead + b.cacheRead,
  cacheWrite: a.cacheWrite + b.cacheWrite,
  totalTokens: a.totalTokens + b.totalTokens,
  costUsd: a.costUsd + b.costUsd,
});

/** プラグインが Bot の発言として足した文。画面では Bot の発言、モデルには外から届いた文として見せる */
export const isPosted = (m: ChatMessage) => m.role === "assistant" && m.author?.type === "event";

/** 画面にだけ出すもの（通話の開始と終了、システムのお知らせ、実行を待たずに足した発言）。モデルや記憶には渡さない */
export const isDisplayOnly = (m: ChatMessage) => !!m.meta.call || !!m.meta.notice || !!m.meta.aside;

export const isTerminalEvent = (e: RunEvent) => e.type === "run.completed" || e.type === "run.failed";

export const THINKING_LEVELS: readonly ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh"];

const isOnOffThinking = (m: Pick<ModelConfig, "thinking">) => m.thinking?.control === "toggle" || m.thinking?.control === "template";

/** "claude-opus-5-5"、"anthropic/claude-opus-5.5"、"claude-sonnet-5-20260101" などから系列と版（5.5 なら 505）を読む */
export function claudeVersion(id: string): { family: string; version: number } | undefined {
  const m = /claude-(fable|mythos|opus|sonnet|haiku)-(\d{1,2})(?:[-.](\d{1,2}))?(?!\d)/.exec(id);
  return m ? { family: m[1]!, version: Number(m[2]) * 100 + Number(m[3] ?? 0) } : undefined;
}

type ThinkingModel = Pick<ModelConfig, "modelId" | "reasoning" | "thinking" | "compat">;

/** 思考の長さを数で指定できない（適応思考だけの）モデルか。一覧の API の答えがあればそれに従い、なければ名前で決める */
export function adaptiveThinkingOnly(model: Pick<ModelConfig, "modelId" | "compat">): boolean {
  const reported = model.compat?.adaptiveThinkingOnly;
  if (typeof reported === "boolean") return reported;
  const c = claudeVersion(model.modelId);
  return !!c && c.version >= 407;
}

/** 適応思考だけのモデルのうち、思考を止められるもの。止められないものは、いちばん浅くして代える */
export function canDisableAdaptiveThinking(modelId: string): boolean {
  const c = claudeVersion(modelId);
  if (!c) return false;
  return c.version < 500 || (c.version === 500 && (c.family === "opus" || c.family === "sonnet")) || c.family === "haiku";
}

/** 思考を止められないモデルか（Claude 5 系の多く） */
const thinkingAlwaysOn = (m: Pick<ModelConfig, "modelId" | "compat">) => adaptiveThinkingOnly(m) && !canDisableAdaptiveThinking(m.modelId);

/** そのモデルで選べる思考の深さ。オン・オフだけのモデルでは high を「オン」とする */
export function allowedThinkingLevels(model: ThinkingModel | undefined): ThinkingLevel[] {
  if (!model?.reasoning) return ["off"];
  if (isOnOffThinking(model)) return ["off", "high"];
  const levels = model.thinking?.levels;
  const alwaysOn = thinkingAlwaysOn(model);
  return THINKING_LEVELS.filter((l) => levels?.[l] !== null && !(alwaysOn && l === "off"));
}

/** 選べない深さなら、近いもの（まず深いほう、なければ浅いほう）に寄せる */
export function closestThinkingLevel(model: ThinkingModel | undefined, level: ThinkingLevel): ThinkingLevel {
  const values = allowedThinkingLevels(model);
  if (values.includes(level)) return level;
  const i = THINKING_LEVELS.indexOf(level);
  return [...THINKING_LEVELS.slice(i), ...THINKING_LEVELS.slice(0, i).reverse()].find((l) => values.includes(l)) ?? "off";
}

/** 空の上書きは undefined に正規化する */
export function normalizeModelOverride(override: ModelOverride | null | undefined): ModelOverride | undefined {
  if (!override) return undefined;
  const next: ModelOverride = {
    ...(override.modelId ? { modelId: override.modelId } : {}),
    ...(override.thinkingLevel ? { thinkingLevel: override.thinkingLevel } : {}),
  };
  return Object.keys(next).length ? next : undefined;
}

// ── 部品で作る画面（プラグインのページ）──────────────────────
// Slack の Block Kit に寄せた、型つきの部品の平らな並び。Web とアプリがそれぞれの部品で描く

/** 部品の中の入力欄。プラグインの設定フォームと同じ形 */
export type UiField = ToolField & { defaultValue?: string | number | boolean };

export type UiTone = "zinc" | "green" | "blue" | "amber" | "red";

export type UiBlock =
  | { type: "text"; text: string; style?: "title" | "body" | "muted" }
  | { type: "markdown"; text: string }
  /** https: か data:image/ の URL だけ出す */
  | { type: "image"; url: string; alt?: string }
  /** 保存できるファイル（会話のカードだけ）。中身は ToolFile にある */
  | ({ type: "file"; size?: number } & ToolFileRef)
  /** 入れ子は 3 段まで */
  | { type: "card"; title?: string; blocks: UiBlock[] }
  | { type: "list"; items: { title: string; subtitle?: string; badge?: { text: string; tone?: UiTone }; action?: string }[] }
  | { type: "table"; columns: string[]; rows: string[][] }
  | { type: "stats"; items: { label: string; value: string }[] }
  /** 1 つ選ぶ質問の選択肢（会話のカードだけ）。押すと、その文字をユーザーの発言として送る。answer は選んだもの。closed なら、もう押せない */
  | { type: "choices"; options: string[]; answer?: string; closed?: true }
  /** action はプラグインに届く */
  | { type: "buttons"; buttons: { label: string; action: string; style?: "primary" | "secondary" | "danger"; confirm?: string }[] }
  /** 送ると { action: submit.action, values } が届く。secret の値は画面に返さない */
  | { type: "form"; id: string; fields: UiField[]; values?: Record<string, unknown>; submit: { label: string; action: string } }
  /** 切り替えると { action, value } が届く */
  | { type: "toggle"; label: string; value: boolean; action: string }
  /** プラグインの画面だけ。tools:call の権限・自動判定・任せるプロバイダーを、本体が描いて保存する。値はプラグインに渡さず、プラグインからは変えられない。tools は権限を出す道具の名前（なければ全部） */
  | { type: "toolAccess"; tools?: string[] }
  | { type: "divider" };

export type UiBlockType = UiBlock["type"];

/** 部品で作る画面 1 枚 */
export interface UiPage {
  title?: string;
  blocks: UiBlock[];
  /** 見えている間、この秒数ごとに読み直す（5 以上） */
  refreshSeconds?: number;
}

/** 会話の発言に添えるカード。waiting なら、答えを待っている印を出す */
export type MessageCard = Pick<UiPage, "title" | "blocks"> & { waiting?: true };

/** 会話のカードへの操作。say は、押した選択肢の文字 */
export type CardActionRequest = UiActionRequest | { say: string };

/** 部品で作る画面への操作 */
export interface UiActionRequest {
  action: string;
  /** フォームを送ったときの値 */
  values?: Record<string, unknown>;
  /** 切り替えなど、1 つの値 */
  value?: unknown;
}

/** 操作のあとの画面。トーストを添えられる */
export type UiActionResult = UiPage & { toast?: { text: string; kind?: "info" | "error" | "success" } };
