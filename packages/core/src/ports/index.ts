// ─────────────────────────────────────────────────────────────
// ポート（差し替えポイント）。アダプタはこれらを実装する。
// ─────────────────────────────────────────────────────────────
import type { AppView, AppViewData, UiPage,
  AgentProfile,
  ApprovalMark,
  ApprovalSummary,
  BotGroup,
  ChatMessage,
  InboxItem,
  MemoryItem,
  MemoryRevision,
  RunOrigin,
  ModelConfig,
  ModelReply,
  ModelRequest,
  PluginKvEntry,
  ProviderConfig,
  PushDevice,
  PushTarget,
  MessageCard,
  OpenQuestion,
  QuestionAnswer,
  QuestionRecord,
  QuestionRequest,
  RunEvent,
  Session,
  Settings,
  ThinkingConfig,
  ThinkingControl,
  ThinkingLevel,
  ToolAction,
  RemoteTask,
  Schedule,
  ScheduleRun,
  Subscription,
  ToolApproval,
  ToolDefinition,
  ToolField,
  ToolJob,
  Share,
  ToolLogin,
  ToolLogLine,
  ToolOutput,
  ToolFile,
  ToolFileRef,
  ToolPrompt,
  ToolPromptResult,
  ToolProviderConfig,
  Usage,
  UserInput,
  VoiceCapabilities,
  VoiceModelDescriptor,
  VoiceModelSummary,
  VoiceProviderConfig,
  VoiceProviderKind,
  VoiceSettings,
  VoiceStatus,
} from "../domain/types.js";

// ── エンジン ────────────────────────────────────────────────

export interface AgentEngine {
  /** ChatMessage.native.engine と一致させる識別子 */
  readonly id: string;
  start(req: RunRequest): RunHandle;
}

export interface RunRequest {
  runId: string;
  sessionId: string;
  spec: ResolvedAgentSpec;
  history: ChatMessage[];
  input: UserInput;
  /**
   * チャットだけ。会話がコンテキストに入らなくなりそうなときだけ、モデルを呼ぶ前に古い部分を要約に置き換える
   * （chat-compaction.ts）。置き換えたら context.compacted を流す。省略時は何もしない（Bot Chat）
   */
  compaction?: RunCompaction;
}

export interface RunCompaction {
  /** 基準にするコンテキスト長 */
  window: number;
  /** この日時（ミリ秒）より前の応答の実測値は使わない。前に要約したときの値は、要約より前の分を含むため */
  since: number;
  /** 今回の入力を保存したメッセージの ID。ここから後ろを残せるようにする */
  inputMessageId: string;
}

/** steer で渡した入力が会話に入ったことの通知。core が保存して message.injected にする */
export interface InputConsumedEvent {
  type: "input.consumed";
  inputId: string;
}

export interface RunHandle {
  /** 実行イベント（run.started は core が出すので、エンジンは message.* / tool.* だけ流す） */
  events: AsyncIterable<RunEvent | InputConsumedEvent>;
  abort(): void;
  /**
   * 実行中の会話に追加する。会話に入った時点で input.consumed を流すこと。
   * 入る前に実行が終わった場合は何も流さない（core が次の実行に回す）。
   */
  steer?(inputId: string, input: UserInput): void;
  done: Promise<RunResult>;
}

export interface RunResult {
  /** この実行で増えたメッセージ（user 以外） */
  messages: ChatMessage[];
  usage: Usage;
  error?: string;
  aborted?: boolean;
}

/** 設定を解決した結果。エンジンにはこれだけ渡す */
export interface ResolvedAgentSpec {
  agentId: string;
  model: ModelConfig;
  provider: ProviderConfig;
  getApiKey(): Promise<string | undefined>;
  systemPrompt: string;
  thinkingLevel: ThinkingLevel;
  params: { temperature?: number; maxTokens?: number };
  /** 1 回の実行でモデルが応答できる回数。省略は制限なし */
  maxTurns?: number;
  tools: ToolSpec[];
  /** 道具の結果に足す情報（callId ごと。実行中に増える）。モデルには渡さない */
  resultMeta: ReadonlyMap<string, ToolResultMeta>;
  hooks: RunHooks;
}

// ── ツール（MCP / skills / 自作ツールの共通形） ─────────────

export interface ToolResultMeta {
  /** 切り詰めた結果の全文の ID */
  fullOutputId?: string;
  /** サーバーが用意した画面の ID */
  appId?: string;
  /** 部品で描く結果（そろえ済み） */
  ui?: UiPage;
  /** 道具が作ったファイル */
  files?: ToolFileRef[];
  approval?: ApprovalMark;
  /** 途中でユーザーに聞いたこと */
  asked?: QuestionRecord[];
  /** 道具を呼んだ応答に添えるカード（そろえ済み） */
  card?: MessageCard;
}

export type JSONSchema = Record<string, unknown>;

export interface ToolSpec {
  name: string;
  label?: string;
  description: string;
  inputSchema: JSONSchema;
  /** 既定は 120 秒 */
  timeoutMs?: number;
  /** 登録された提供元の道具なら、その元の名前 */
  origin?: { providerId: string; tool: string };
  execute(args: unknown, ctx: ToolContext): Promise<ToolResult>;
}

export interface ToolContext {
  runId: string;
  sessionId: string;
  callId: string;
  signal?: AbortSignal;
  /** 結果がこの長さ（estimateTokens）を超えると、間が省かれる。自分で区切れる道具だけが使う */
  maxResultTokens?: number;
  onUpdate?(partial: ToolResult): void;
  /** ユーザーに質問する。答えを待つ間は、制限時間を止める */
  ask?(q: QuestionRequest, signal?: AbortSignal): Promise<QuestionAnswer>;
  /** その Bot のモデルを 1 回使う。断られたら undefined */
  generate?(r: ModelRequest, signal?: AbortSignal): Promise<ModelReply | undefined>;
  /** この呼び出しを、ユーザーが承認のカードで許可した */
  approvedByUser?: boolean;
  /** 会話のファイルを読む（道具が作ったもの、道具の結果の画像、会話に送られた画像）。同じ会話のものだけ。なければ undefined */
  file?(id: string): Promise<ToolFile | undefined>;
  /** 続きを裏で待ってもらう。ref は ToolDriver.tasks に渡す番号。戻り値を、そのまま道具の結果にする */
  later?(task: { ref: string; expiresAt?: string }): Promise<ToolResult>;
}

export interface ToolResult {
  content: ({ type: "text"; text: string } | { type: "image"; mimeType: string; data: string })[];
  details?: unknown;
  isError?: boolean;
  /** サーバーが用意した画面。モデルには渡さない */
  app?: AppViewData;
  /** 部品で描く結果（docs/plugins.md の部品で作る画面と同じ形）。モデルには渡さず、道具のカードに出す。押す部品は出さない */
  ui?: UiPage;
  /** ユーザーに見せるファイル（生成した画像など）。モデルには渡さず、保存した ID だけを伝える */
  files?: { name: string; mimeType: string; data: Uint8Array }[];
  /** ユーザーに選んでもらう質問。道具を呼んだ応答にボタンで出し、そこで番を終える。Bot の会話だけ */
  choices?: { question: string; options: string[] };
  /** この結果をモデルに渡して続けさせず、番を終える */
  endTurn?: boolean;
}

export interface RunHooks {
  beforeToolCall?(call: { name: string; args: unknown; callId: string }): Promise<{ block?: boolean; reason?: string } | void>;
  afterToolCall?(call: { name: string; args: unknown; callId: string; result: ToolResult }): Promise<Partial<ToolResult> | void>;
}

// ── 拡張点 ─────────────────────────────────

export interface ResolveContext {
  agent: AgentProfile;
  model: ModelConfig;
  provider: ProviderConfig;
  sessionId: string;
}

/** 道具の種類。ここから、ユーザーが提供元（ToolProviderConfig）を登録する */
export interface WatchEvents {
  /** 見張り始めた */
  ready(): void;
  updated(uri: string): void;
}

export interface ToolDriver {
  kind: string;
  label: string;
  description: string;
  /** 複数の提供元を登録できるか。できる種類では、道具の名前に提供元の ID を付ける */
  multiple: boolean;
  /** システムの道具。起動時に必ず登録し、削除はできない（無効化はできる）。設定のいらないものだけ */
  system?: boolean;
  fields: ToolField[];
  /** 正しくなければ KarakuriError("invalid") を投げる */
  parseConfig(raw: Record<string, unknown>): Record<string, unknown>;
  /** 秘密の値の形を、保存する前に確かめる。正しくなければ KarakuriError("invalid") を投げる。理由に値を含めない */
  checkSecret?(name: string, value: string): void;
  /** 道具の一覧を得る。接続の確認も兼ねる */
  discover(p: ToolProviderRuntime, signal: AbortSignal): Promise<ToolDefinition[]>;
  execute(p: ToolProviderRuntime, tool: string, args: unknown, ctx: ToolContext & AgentToolContext): Promise<ToolResult>;
  /** Bot ごとの設定（ToolBinding.settings）。ない種類では受け付けない */
  binding?: {
    /** 省略された項目を埋める。正しくなければ KarakuriError("invalid") を投げる */
    parse(raw: Record<string, unknown>, agentId: string): Promise<Record<string, unknown>>;
    /** 値を SecretStore に置く項目の名前 */
    secretNames(settings: Record<string, unknown>): string[];
    /** 道具の説明に足す、その Bot だけの内容（使えるフォルダなど） */
    describe?(tool: string, settings: Record<string, unknown>): string | undefined;
    /** その Bot の作業フォルダ。画面のファイラーで開く */
    workDir?(settings: Record<string, unknown>): string | undefined;
  };
  /** 引数の中身から、決まりの結果を厳しくするか、そのまま通してよいかを決める。禁止は緩まない */
  assess?(tool: string, args: unknown, settings: Record<string, unknown>): ToolAssessment | undefined;
  /** 「今後許可・今後拒否」の候補と、設定への足し方。ない道具では、その道具すべての扱いだけを選べる */
  remember?: {
    options(tool: string, args: unknown, settings: Record<string, unknown>): { allow: { label: string; settings: unknown }[]; deny: { label: string; settings: unknown }[] } | undefined;
    apply(settings: Record<string, unknown>, change: unknown): Record<string, unknown>;
  };
  /** Bot の削除や、Bot から道具を外したとき。その Bot のために動いているものを止める */
  releaseAgent?(agentId: string): Promise<void>;
  /** Bot のために裏で動かしている処理。画面から見て、止めるためのもの */
  jobs?: {
    list(agentId: string): ToolJob[];
    get(agentId: string, id: string): ToolJob;
    stop(agentId: string, id: string): Promise<ToolJob>;
  };
  /** 予定の前に動かすスクリプト。Bot を介さずに動く */
  script?: {
    /** これを選んでいる Bot だけが使える */
    tool: string;
    run(p: ToolProviderRuntime, s: { command: string; cwd?: string; timeoutMs: number }, ctx: AgentToolContext & { signal: AbortSignal }): Promise<ScriptResult>;
  };
  timeoutMs?: number;
  /** Bot の会話や記録が前提か。プラグインからは呼べない（binding がある種類も同じ） */
  needsAgent?: boolean;
  /** 一覧を外のサーバーが決めるか。自動で取り直したときは、すでにある定義を変えない（会話の先頭側が変わると、キャッシュが消えるため） */
  remoteTools?: boolean;
  /** 一覧の取得の制限時間。既定は 15 秒 */
  discoverTimeoutMs?: number;
  /** 種類が自分で書く秘密の名前。提供元を消すときに一緒に消す */
  internalSecrets?: string[];
  /** ログインが要る種類だけ */
  login?: {
    /** ログインのない設定では undefined */
    status(p: ToolProviderRuntime): Promise<ToolLogin | undefined>;
    /** ログインを始め、開く URL を返す */
    start(p: ToolProviderRuntime, o: { redirectUrl: string; userId: string }): Promise<{ url: string }>;
    /** 戻ってきた。自分が始めたものでなければ undefined */
    finish(params: URLSearchParams, userId: string, runtime: (id: string) => Promise<ToolProviderRuntime>): Promise<{ providerId: string } | undefined>;
    logout(p: ToolProviderRuntime): Promise<void>;
  };
  /** 人が選んで入力欄に入れる定型文。Bot には渡さない */
  prompts?: {
    list(p: ToolProviderRuntime): Promise<ToolPrompt[]>;
    get(p: ToolProviderRuntime, name: string, args: Record<string, string>): Promise<ToolPromptResult>;
    /** 引数の候補。対応していなければ空 */
    complete(p: ToolProviderRuntime, q: { name: string; arg: string; value: string; args: Record<string, string> }): Promise<string[]>;
  };
  /** リソースの変更を見張る */
  watch?: {
    /** Bot が中身を読むための道具 */
    tool: string;
    /** 選ぶための候補 */
    resources(p: ToolProviderRuntime): Promise<{ uri: string; name: string }[]>;
    /** つながっている間は戻らない。切れたら戻るか、例外を投げる。signal で止めたら静かに戻る */
    run(p: ToolProviderRuntime, uris: string[], on: WatchEvents, signal: AbortSignal): Promise<void>;
  };
  /** 相手の側で長く続く処理を、後から待つ */
  tasks?: {
    /** 続きを確かめる道具の名前。中身は core が持つ */
    tool: string;
    /** 終わるまで戻らない。つながらなければ例外を投げる。もう分からない番号では、失敗の結果を返す */
    wait(p: ToolProviderRuntime, ref: string, o: Pick<ToolContext, "ask" | "generate"> & { signal: AbortSignal; onStatus?(text: string): void }): Promise<ToolResult>;
    /** 止めるよう頼む。従うかは相手による */
    cancel(p: ToolProviderRuntime, ref: string): Promise<void>;
  };
  /** サーバーが用意した画面からの呼び出し */
  apps?: {
    /** model は Bot にも見える道具か、app は画面から呼んでよい道具か */
    tool(p: ToolProviderRuntime, name: string): Promise<{ label?: string; model: boolean; app: boolean } | undefined>;
    /** 結果は、サーバーが返した形のまま */
    call(p: ToolProviderRuntime, name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<unknown>;
  };
  /** 外のサーバーが配る手順書。ユーザーが中身を見てから取り込む。Bot には直接渡さない */
  skills?: {
    list(p: ToolProviderRuntime): Promise<RemoteSkill[]>;
    /** 中身を取り、書かれているハッシュと合うかを確かめる */
    fetch(p: ToolProviderRuntime, uri: string): Promise<RemoteSkill & { contents: { path: string; data: Uint8Array }[] }>;
  };
  /** 道具の一覧が変わったと、サーバーから知らされたときに呼ぶもの。起動時に 1 回だけ渡す */
  onToolsChanged?(fn: (providerId: string) => void): void;
  /** 提供元が送ってきたログの新しい分。メモリにだけ置く */
  logs?(providerId: string): ToolLogLine[];
  /** 設定の変更・削除・サーバーの停止のとき。つないだままのものを閉じる */
  close?(providerId: string): Promise<void>;
}

export interface ScriptResult {
  exitCode: number;
  timedOut: boolean;
  stdout: string;
  stderr: string;
}

/** どの Bot が呼んだかと、その Bot だけの設定 */
export interface AgentToolContext {
  agentId: string;
  /** 今の実行のきっかけ。分からなければ undefined（ユーザーが始めたとはみなさない） */
  origin?: RunOrigin;
  settings: Record<string, unknown>;
  agentSecret(name: string): Promise<string | undefined>;
  /** その Bot が選んだスキル。1 つもなければ undefined */
  skills?: SkillAccess;
  /** その Bot の作業フォルダ。作業フォルダを持つ道具を選んでいなければ undefined */
  workDir?: string;
  /** その Bot が触れる共有のフォルダ（絶対パス。リンクをたどった先） */
  shares?: SharedAccess;
}

export interface SharedAccess {
  read: string[];
  write: string[];
}

/** スキルのスクリプトを動かすために、コマンドに足すもの */
export interface SkillAccess {
  /** 選んだスキルのフォルダと、スクリプト用の Python。読むだけ */
  readPaths: string[];
  /** PATH の先頭に足す場所 */
  bin?: string;
}

// ── スキル（手順書） ───────────────────────────────────

/** 取り込み元と、取り込んだときの中身 */
export interface SkillOrigin {
  providerId: string;
  /** 取り込んだときの、提供元の名前 */
  name: string;
  uri: string;
  files: { path: string; digest: string }[];
  importedAt: string;
}
export interface RemoteSkill {
  uri: string;
  name: string;
  description: string;
  files: { path: string; digest: string; size: number }[];
  /** 取り込めない理由 */
  problem?: string;
}
export interface SkillEntry {
  /** フォルダ名 */
  name: string;
  description: string;
  dir: string;
  /** 使えない理由。あれば Bot には渡さない */
  error?: string;
  /** 外のサーバーから取り込んだもの */
  origin?: SkillOrigin;
}

export interface SkillFile {
  path: string;
  size: number;
}

/** スキルの置き場所。正はファイルで、呼ぶたびに読む。形とパスの検査も受け持つ */
export interface SkillStore {
  readonly root: string;
  list(): Promise<SkillEntry[]>;
  /** SKILL.md も含む */
  files(dir: string): Promise<SkillFile[]>;
  read(dir: string, file: string): Promise<Uint8Array>;
  /** すべて書けたときだけ現れる。戻り値は、取り込まなかったファイル */
  add(name: string, files: { path: string; data: Uint8Array }[], origin?: SkillOrigin): Promise<string[]>;
  /** フォルダごと入れ替える。すべて書けたときだけ替わる */
  replace(dir: string, files: { path: string; data: Uint8Array }[], origin: SkillOrigin): Promise<string[]>;
  write(dir: string, file: string, data: Uint8Array): Promise<void>;
  deleteFile(dir: string, file: string): Promise<void>;
  delete(dir: string): Promise<void>;
  /** スクリプト用の Python（venv）。ユーザーが用意していなければ undefined */
  venv(): Promise<string | undefined>;
}

export interface ToolAssessment {
  /** 少なくともこの厳しさにする */
  atLeast?: ToolAction;
  /** 全体が、ユーザーが許可したものだけでできている。自動と承認が必要を、許可にする */
  allow?: boolean;
  /** 承認のカードに出す理由 */
  reasons?: string[];
}

export interface ToolProviderRuntime {
  id: string;
  /** 画面での名前。失敗の文に使う */
  name: string;
  config: Record<string, unknown>;
  secret(name: string): Promise<string | undefined>;
  /**
   * ToolDriver.internalSecrets の値を書く。setSecret と違い、つないだものを閉じない。
   * 受け取った後に、提供元の削除・ログアウト・設定の変更があれば、書かずに false を返す
   */
  setInternalSecret(name: string, value: string | undefined): Promise<boolean>;
}

export interface PromptContributor {
  id: string;
  contribute(ctx: ResolveContext): Promise<string | undefined>;
}

export interface HookProvider {
  id: string;
  hooks(ctx: ResolveContext): Promise<RunHooks>;
}

// ── モデルカタログ ──────────────────────────────────────────

export interface CatalogProvider {
  catalog: string;
  kind: string;
  baseUrl: string;
  envKey?: string;
  modelCount: number;
}

/**
 * プロバイダーから得たモデルの情報。返ってこなかった項目は入れない（既定値で埋めない）。
 * thinking の null は「切り替えられる思考がない」
 */
export type DiscoveredModel = Pick<ModelConfig, "modelId"> & Partial<Omit<ModelConfig, "id" | "providerId" | "modelId" | "thinking">> & { thinking?: ThinkingConfig | null };

export interface ModelCatalog {
  /** 組み込みカタログのプロバイダー一覧 */
  listProviders(): CatalogProvider[];
  /** 組み込みカタログのモデル一覧（ModelConfig の id/providerId は呼び出し側で埋める） */
  listModels(catalog: string): Omit<ModelConfig, "id" | "providerId">[];
  /** プロバイダーの API に問い合わせてモデル候補を得る。一覧の API がない、または失敗したら例外 */
  discover(provider: ProviderConfig, apiKey: string | undefined): Promise<DiscoveredModel[]>;
  /**
   * 思考を実際に切り替えられる方式を調べる（短い補完を数回）。
   * thinking は見つかった方式。どれも効かなければ null
   */
  detectThinking(
    provider: ProviderConfig,
    model: ModelConfig,
    apiKey: string | undefined,
  ): Promise<{ thinking: ThinkingConfig | null; tried: { control: ThinkingControl; off?: boolean; on?: boolean; error?: string }[] }>;
  /** 疎通テスト（短い補完を 1 回） */
  ping(provider: ProviderConfig, model: ModelConfig, apiKey: string | undefined): Promise<{ ok: boolean; latencyMs: number; text?: string; error?: string }>;
}

// ── 永続化 ──────────────────────────────────────────────────

export interface Repository<T extends { id: string }> {
  list(): Promise<T[]>;
  get(id: string): Promise<T | null>;
  upsert(value: T): Promise<T>;
  delete(id: string): Promise<boolean>;
}

export type ProviderRepo = Repository<ProviderConfig>;
export type ModelRepo = Repository<ModelConfig>;
export type AgentRepo = Repository<AgentProfile>;

export type GroupRepo = Repository<BotGroup>;

export interface SessionRepo extends Repository<Session> {
  /** 指定した項目だけを書き換える（undefined は消す）。同時に更新されたほかの項目を壊さない。なければ null */
  patch(id: string, patch: Partial<Omit<Session, "id" | "kind" | "agentId">>): Promise<Session | null>;
  listByAgent(agentId: string): Promise<Session[]>;
}

export interface InboxRepo {
  /** まとめて 1 トランザクションで保存する */
  save(items: InboxItem[]): Promise<void>;
  get(id: string): Promise<InboxItem | null>;
  /** 未処理・処理中のもの（届いた順） */
  listOpen(agentId?: string): Promise<InboxItem[]>;
  listByChain(chainId: string): Promise<InboxItem[]>;
  deleteByAgent(agentId: string): Promise<void>;
}

export interface MemoryRepo {
  /** 作られた順 */
  listItems(agentId: string, status?: MemoryItem["status"]): Promise<MemoryItem[]>;
  /** 新しい順 */
  listRevisions(agentId: string): Promise<MemoryRevision[]>;
  /** 項目・履歴・会話の切り詰めを、1 つのトランザクションで保存する。履歴は新しい 50 件だけ残す */
  apply(change: {
    agentId: string;
    items: MemoryItem[];
    revision?: MemoryRevision;
    context?: { sessionId: string; startMessageId: string; trimmedAt: string };
  }): Promise<void>;
  deleteByAgent(agentId: string): Promise<void>;
}

export const MAX_MEMORY_REVISIONS = 50;

export type ToolProviderRepo = Repository<ToolProviderConfig>;

export interface ToolOutputRepo {
  save(output: ToolOutput): Promise<void>;
  get(id: string): Promise<ToolOutput | null>;
}

/** 会話を消すと、一緒に消える */
export interface ToolFileRepo {
  save(file: ToolFile): Promise<void>;
  get(id: string): Promise<ToolFile | null>;
}

export const MAX_SCHEDULE_RUNS = 50;

export interface ScheduleRepo extends Repository<Schedule> {
  /** 予定と記録を、1 つのトランザクションで保存する。記録は予定ごとに新しい 50 件だけ残す */
  begin(schedule: Schedule, run: ScheduleRun): Promise<void>;
  /** 今ある記録を書き換える。なければ何もしない（予定ごと消されたとき） */
  saveRun(run: ScheduleRun): Promise<void>;
  /** 新しい順 */
  listRuns(scheduleId: string, limit?: number): Promise<ScheduleRun[]>;
  /** script か delivering のもの */
  listOpenRuns(): Promise<ScheduleRun[]>;
  deleteRun(id: string): Promise<void>;
}

/** 会話を消すと、一緒に消える */
export interface AppViewRepo {
  save(view: AppView): Promise<void>;
  get(id: string): Promise<AppView | null>;
}

export interface ToolApprovalRepo {
  save(approval: ToolApproval): Promise<void>;
  get(id: string): Promise<ToolApproval | null>;
  /** 古い順 */
  listPending(): Promise<ToolApproval[]>;
  /** pending のときだけ書き換える。そうでなければ null */
  settle(id: string, patch: Pick<ToolApproval, "status" | "note" | "decidedAt">): Promise<ToolApproval | null>;
  /** pending のときだけ要約を足す。そうでなければ null */
  summarize(id: string, summary: ApprovalSummary): Promise<ToolApproval | null>;
}

export interface MessageRepo {
  get(id: string): Promise<ChatMessage | null>;
  delete(id: string): Promise<void>;
  append(messages: ChatMessage[]): Promise<void>;
  listBySession(sessionId: string): Promise<ChatMessage[]>;
  /** 新しい方から limit 件（返す並びは古い順）。before はその ID より前。before が無ければ null */
  page(sessionId: string, q: { limit: number; before?: string }): Promise<{ messages: ChatMessage[]; hasMore: boolean } | null>;
  /**
   * through のメッセージから最新まで（その前の context 件も含める。最新の limit 件より少なくはしない）。古い順。
   * through が無ければ null
   */
  pageThrough(sessionId: string, q: { through: string; limit: number; context: number }): Promise<{ messages: ChatMessage[]; hasMore: boolean } | null>;
  /** id のメッセージと、その前後。古い順。id が無ければ null */
  around(sessionId: string, id: string, q: { before: number; after: number }): Promise<ChatMessage[] | null>;
  /**
   * 本文（ユーザーと Bot の発言の文字）に、terms がすべて含まれるメッセージ。新しい順。
   * sessionIds の会話だけを探す。大文字と小文字は区別しない
   */
  search(q: { terms: string[]; sessionIds: string[]; limit: number }): Promise<ChatMessage[]>;
  /** 切り詰めた結果の全文（ToolOutput）・道具が作ったファイル・承認の記録も一緒に消す */
  deleteBySession(sessionId: string): Promise<void>;
}

export interface SettingsRepo {
  get(): Promise<Settings>;
  update(patch: Partial<Settings>): Promise<Settings>;
}

export interface SecretStore {
  get(ref: string): Promise<string | undefined>;
  set(ref: string, value: string): Promise<void>;
  delete(ref: string): Promise<void>;
  has(ref: string): Promise<boolean>;
}

/** プラグインごとの KVS。必ず pluginId で区切る */
export interface PluginKvRepo {
  get(pluginId: string, key: string): Promise<PluginKvEntry | undefined>;
  set(pluginId: string, key: string, value: unknown, updatedAt: string): Promise<void>;
  delete(pluginId: string, key: string): Promise<boolean>;
  list(pluginId: string, prefix?: string): Promise<PluginKvEntry[]>;
}

/** プラグインの外部イベント重複排除。期限切れは定期的に掃除する */
export interface PluginDedupeRepo {
  /** 未登録または期限切れなら記録して true。有効なキーが既にあれば false */
  claim(pluginId: string, botId: string, dedupeKey: string, expiresAt: string, now: string): Promise<boolean>;
  /** 届けられなかったときに、記録を取り消す */
  release(pluginId: string, botId: string, dedupeKey: string): Promise<void>;
  purge(now: string): Promise<void>;
}

export interface Stores {
  providers: ProviderRepo;
  models: ModelRepo;
  agents: AgentRepo;
  groups: GroupRepo;
  sessions: SessionRepo;
  messages: MessageRepo;
  inbox: InboxRepo;
  memory: MemoryRepo;
  toolProviders: ToolProviderRepo;
  subscriptions: Repository<Subscription>;
  remoteTasks: Repository<RemoteTask>;
  pushDevices: Repository<PushDevice>;
  /** 消すと、記録も消える */
  schedules: ScheduleRepo;
  toolOutputs: ToolOutputRepo;
  toolFiles: ToolFileRepo;
  appViews: AppViewRepo;
  approvals: ToolApprovalRepo;
  openQuestions: Repository<OpenQuestion>;
  shares: Repository<Share>;
  settings: SettingsRepo;
  secrets: SecretStore;
  pluginKv?: PluginKvRepo;
  pluginDedupe?: PluginDedupeRepo;
}

// ── 端末への通知 ────────────────────────────────────────────

export interface PushMessage {
  title: string;
  body: string;
  /** 開く会話（/b/<id> か /c/<id>） */
  path: string;
  /** 同じものは、端末の上で置き換える */
  tag: string;
  ttlSeconds: number;
}

export type PushResult =
  | { status: "ok" }
  /** 登録がもう無効。消してよい */
  | { status: "gone" }
  | { status: "retry"; afterMs?: number; error: string }
  | { status: "failed"; error: string };

/** 端末の種類ごとに 1 つ。例外は投げない */
export interface PushSender {
  kind: string;
  /** 端末が登録するときに使う鍵。要らない種類では省く */
  publicKey?(): Promise<string>;
  /** 登録入力の検証と一意なキー（ID の元）の取り出し。不正なら KarakuriError("invalid") を投げる */
  parseTarget?(raw: Record<string, unknown>): { key: string; target: PushTarget };
  send(device: PushDevice, message: PushMessage): Promise<PushResult>;
}

// ── 長期記憶 ────────────────────────────────────────────────

/** 新着のユーザーの発言に、過去の記録を添える口（docs/long-term-memory.md 4 章 ①） */
export interface TurnRecall {
  /** 添える記録の本文。なければ undefined。返信を待たせないよう、速く返すこと */
  recall(q: { agentId: string; sessionId: string; text: string; signal: AbortSignal }): Promise<string | undefined>;
  /** 入力中の下書き。送信より前に探しておく。結果は待たない */
  draft(q: { agentId: string; sessionId: string; text: string }): void;
}

// ── 音声エンジン（speech.cpp など） ─────────────────────────

export interface SpeechProbeResult {
  connected: boolean;
  models?: {
    tts?: VoiceModelSummary;
    asr?: VoiceModelSummary;
    vad?: VoiceModelSummary;
  };
  voices: string[];
  capabilities: VoiceStatus["capabilities"];
  /** 合成モデルが受け付けるオプション名一覧 */
  ttsOptions?: string[];
  /** 認識モデルが受け付けるオプション名一覧 */
  asrOptions?: string[];
  error?: string;
}

export interface RealtimeTranscriptionEvents {
  onSpeechStarted(): void;
  onSpeechStopped?(): void;
  onTranscript(text: string, final: boolean): void;
  onError(error: Error): void;
}

export interface RealtimeTranscriptionSession {
  /** sampleRate (16000 or 24000) の s16le mono PCM を追加する */
  appendAudio(pcm: Uint8Array, sampleRate: 16000 | 24000): void;
  commit(): void;
  clear(): void;
  close(): void;
}

export interface SynthesizeRequest {
  baseUrl: string;
  text: string;
  tts: VoiceSettings["tts"];
  responseFormat: "wav" | "pcm";
  signal?: AbortSignal;
}

export interface SynthesizedStream {
  sampleRate: number;
  chunks: AsyncIterable<Uint8Array>;
}

export interface SpeechBackend {
  readonly kind: "speech.cpp";
  probe(baseUrl: string, signal?: AbortSignal): Promise<SpeechProbeResult>;
  openTranscription(
    opts: {
      baseUrl: string;
      asr: VoiceSettings["asr"];
      keywords?: string[];
    },
    events: RealtimeTranscriptionEvents,
  ): Promise<RealtimeTranscriptionSession>;
  synthesize(req: SynthesizeRequest): Promise<SynthesizedStream>;
}

export interface VoiceProviderProbeResult {
  connected: boolean;
  models: VoiceModelDescriptor[];
  capabilities: VoiceCapabilities;
  error?: string;
}

export interface VoiceModelUploadInput {
  id?: string;
  name: string;
  task: "tts" | "yomi" | "asr";
  filename: string;
  bytes: Uint8Array;
  voices?: string[];
  yomiModelId?: string;
}

export interface VoiceModelImportUrlInput {
  url: string;
  id?: string;
  name: string;
  task: "tts" | "yomi" | "asr";
  voices?: string[];
  yomiModelId?: string;
}

export interface VoiceModelUpdateInput {
  name?: string;
  voices?: string[];
  yomiModelId?: string | null;
}

export interface VoiceProviderAdapter {
  readonly kind: VoiceProviderKind;
  probe(provider: VoiceProviderConfig, signal?: AbortSignal): Promise<VoiceProviderProbeResult>;
  openTranscription?(
    req: {
      provider: VoiceProviderConfig;
      modelId?: string;
      asr: VoiceSettings["asr"];
      keywords?: string[];
    },
    events: RealtimeTranscriptionEvents,
  ): Promise<RealtimeTranscriptionSession>;
  synthesize?(req: {
    provider: VoiceProviderConfig;
    modelId?: string;
    text: string;
    tts: VoiceSettings["tts"];
    responseFormat: "wav" | "pcm";
    signal?: AbortSignal;
  }): Promise<SynthesizedStream>;
  uploadModel?(provider: VoiceProviderConfig, input: VoiceModelUploadInput): Promise<VoiceModelDescriptor>;
  importModelFromUrl?(provider: VoiceProviderConfig, input: VoiceModelImportUrlInput): Promise<VoiceModelDescriptor>;
  updateModel?(provider: VoiceProviderConfig, modelId: string, patch: VoiceModelUpdateInput): Promise<VoiceModelDescriptor>;
  deleteModel?(provider: VoiceProviderConfig, modelId: string): Promise<void>;
}

// ── その他 ──────────────────────────────────────────────────

export interface Logger {
  debug(msg: string, data?: Record<string, unknown>): void;
  info(msg: string, data?: Record<string, unknown>): void;
  warn(msg: string, data?: Record<string, unknown>): void;
  error(msg: string, data?: Record<string, unknown>): void;
}

export interface Clock {
  now(): Date;
}

export interface IdGenerator {
  next(prefix?: string): string;
}
