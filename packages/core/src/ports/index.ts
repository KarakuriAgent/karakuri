// ─────────────────────────────────────────────────────────────
// ポート（差し替えポイント）。アダプタはこれらを実装する。
// ─────────────────────────────────────────────────────────────
import type {
  AgentProfile,
  ChatMessage,
  InboxItem,
  ModelConfig,
  ProviderConfig,
  RunEvent,
  Session,
  Settings,
  ThinkingLevel,
  Usage,
  UserInput,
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
  tools: ToolSpec[];
  hooks: RunHooks;
}

// ── ツール（MCP / skills / 自作ツールの共通形） ─────────────

export type JSONSchema = Record<string, unknown>;

export interface ToolSpec {
  name: string;
  label?: string;
  description: string;
  inputSchema: JSONSchema;
  execute(args: unknown, ctx: ToolContext): Promise<ToolResult>;
}

export interface ToolContext {
  runId: string;
  sessionId: string;
  callId: string;
  signal?: AbortSignal;
  onUpdate?(partial: ToolResult): void;
}

export interface ToolResult {
  content: ({ type: "text"; text: string } | { type: "image"; mimeType: string; data: string })[];
  details?: unknown;
  isError?: boolean;
}

export interface RunHooks {
  beforeToolCall?(call: { name: string; args: unknown; callId: string }): Promise<{ block?: boolean; reason?: string } | void>;
  afterToolCall?(call: { name: string; args: unknown; callId: string; result: ToolResult }): Promise<Partial<ToolResult> | void>;
}

// ── 拡張点（v0 では未登録） ─────────────────────────────────

export interface ResolveContext {
  agent: AgentProfile;
  model: ModelConfig;
  provider: ProviderConfig;
  sessionId: string;
}

export interface ToolProvider {
  id: string;
  listTools(ctx: ResolveContext): Promise<ToolSpec[]>;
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

export interface ModelCatalog {
  /** 組み込みカタログのプロバイダー一覧 */
  listProviders(): CatalogProvider[];
  /** 組み込みカタログのモデル一覧（ModelConfig の id/providerId は呼び出し側で埋める） */
  listModels(catalog: string): Omit<ModelConfig, "id" | "providerId">[];
  /** プロバイダーへ問い合わせてモデル候補を得る（OpenAI 互換の /models など） */
  discover(provider: ProviderConfig, apiKey: string | undefined): Promise<Omit<ModelConfig, "id" | "providerId">[]>;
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

export interface SessionRepo extends Repository<Session> {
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

export interface MessageRepo {
  append(messages: ChatMessage[]): Promise<void>;
  listBySession(sessionId: string): Promise<ChatMessage[]>;
  /** 新しい方から limit 件（返す並びは古い順）。before はその ID より前。before が無ければ null */
  page(sessionId: string, q: { limit: number; before?: string }): Promise<{ messages: ChatMessage[]; hasMore: boolean } | null>;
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

export interface Stores {
  providers: ProviderRepo;
  models: ModelRepo;
  agents: AgentRepo;
  sessions: SessionRepo;
  messages: MessageRepo;
  inbox: InboxRepo;
  settings: SettingsRepo;
  secrets: SecretStore;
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
