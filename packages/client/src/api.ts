// karakuri の HTTP API。Web とアプリで共有する。通信と認証は ports から受け取る
import type { CardActionRequest, MessageCard, UiActionRequest, UiActionResult, UiBlock, UiField, UiPage, UiTone, AgentProfile, AgentVoiceConfig, ApiTokenView, BotGroup, BotState, ChatMessage, InboxItem, MemoryItem, MemoryRevision, ModelConfig, ModelOverride, ProviderConfig, PushDeviceView, QuestionField, RunEvent, Schedule, ScheduleRun, ScheduleRunView, ScheduleView, ServerEvent, Session, Settings, Share, SubscriptionView, ToolAction, ToolApproval, ToolBinding, ToolField, ToolJob, ToolLogLine, ToolPolicy, ToolPrompt, ToolPromptResult, ToolProviderView, ToolQuestion, VoiceApprovalPrompt, VoiceCapabilities, VoiceClientEvent, VoiceConfigPatch, FocusVoice, FocusVoicesState, VoiceModelDescriptor, VoiceModelTask, VoiceProviderConfig, VoiceProviderKind, VoiceProviderStatus, VoiceServerEvent, VoiceSettings, VoiceStatus } from "@karakuri/core/types";
import type { CatalogProvider } from "@karakuri/core/ports";
import type { AuthPort, HttpPort } from "./ports";
import { parseSSE } from "./sse";

export { DEFAULT_MAX_TURNS, MAIN_GROUP_ID } from "@karakuri/core/types";
export type { UiActionRequest, UiActionResult, UiBlock, UiField, UiPage, UiTone };
export type { CardActionRequest, MessageCard, AgentVoiceConfig, ApiTokenView, BotGroup, BotState, InboxItem, MemoryItem, MemoryRevision, ServerEvent, AgentProfile, ChatMessage, ModelConfig, ModelOverride, ProviderConfig, PushDeviceView, QuestionField, RunEvent, Schedule, ScheduleRunView, ScheduleView, Session, Settings, CatalogProvider, SubscriptionView, ToolAction, ToolApproval, ToolBinding, ToolJob, ToolLogLine, ToolPolicy, ToolPrompt, ToolPromptResult, ToolProviderView, ToolQuestion, VoiceApprovalPrompt, VoiceCapabilities, VoiceClientEvent, VoiceConfigPatch, FocusVoice, FocusVoicesState, VoiceModelDescriptor, VoiceModelTask, VoiceProviderConfig, VoiceProviderKind, VoiceProviderStatus, VoiceServerEvent, VoiceSettings, VoiceStatus };
export type DecidedApproval = ToolApproval & { remembered?: string; rememberError?: string };
export type ToolKind = { kind: string; label: string; description: string; multiple: boolean; fields: ToolField[] };
export type ModelCandidate = Omit<ModelConfig, "id" | "providerId"> & { registered: boolean; contextGuessed?: true };
export type Me = { sub: string; email?: string; name?: string; via: string };
export type SessionDetail = Session & { activeRunId: string | null };
/** avatar / approvalJudge / voice / maxTurns は、省略すると今のままで、null で外す */
export type AgentBody = Partial<Omit<AgentProfile, "avatar" | "approvalJudge" | "voice" | "maxTurns">> & {
  maxTurns?: number | null;
  avatar?: AgentProfile["avatar"] | null;
  approvalJudge?: AgentProfile["approvalJudge"] | null;
  voice?: AgentVoiceConfig | null;
};
export type BotView = AgentProfile & { state: BotState };
export type BotChat = Session & { activeRunId: string | null; pending: InboxItem[] };
/** 先に uploadFile で送った画像。本体には id だけを送り、mimeType と data（base64）は送った直後の吹き出しに出す */
export type SentAttachment = { id: string; mimeType: string; data: string };
export type UserInput = { text: string; images?: { mimeType: string; data: string }[]; attachments?: SentAttachment[] };
/** 受け取り口（/v1/uploads）の返事。received が size と同じならそろっている */
export type UploadInfo = { id: string; name: string; mimeType: string; size: number; received: number; done: boolean };
export type BotSendInput = UserInput & { override?: ModelOverride };
/** 会話の検索の 1 件（core の ConversationHit と同じ形） */
export type ConversationHit = {
  sessionId: string;
  kind: "chat" | "bot";
  agentId: string;
  title: string;
  messageId: string;
  role: "user" | "assistant";
  author?: ChatMessage["author"];
  snippet: string;
  createdAt: string;
};
export type TestResult = { modelId: string; ok: boolean; latencyMs: number; text?: string; error?: string };

/** 作業フォルダの中身（packages/tools-command の WorkspaceListing と同じ形） */
export type WorkspaceEntry = { name: string; kind: "dir" | "file" | "link" | "other"; size: number; modifiedAt: string };
export type WorkspaceListing = { root: string; path: string; entries: WorkspaceEntry[]; truncated?: true };

/** 画面のファイラーで開く場所。文字なら Bot（とチャット用エージェント）の作業フォルダ、groupId ならグループの共有フォルダ */
export type FileArea = string | { groupId: string };
/** Bot どうしの共有。path は絶対パス */
export type ShareView = Share & { path: string };

export type SkillView = { name: string; description: string; tokens: number; error?: string; usedBy: string[]; scripts: boolean; from?: string };
export type RemoteSkillView = { uri: string; name: string; description: string; files: number; size: number; problem?: string; local?: string; changed?: boolean };
export type AppViewInfo = { id: string; title: string; from: string; args: unknown; result: unknown; definition: unknown; blocked: string[] };
export type AppCallResult = { result: unknown } | { confirm: { label: string; reasons?: string[] } };
export type SkillPreview = { uri: string; name: string; description: string; digest: string; scripts: boolean; files: { path: string; size: number; text?: string }[]; edited?: string[] };
/** 長期記憶の事実（packages/memory-longterm の FactView と同じ形） */
export type LongTermFact = {
  id: string;
  text: string;
  kind: string;
  scope: "user" | "agent";
  agentId: string;
  botName?: string;
  validFrom: string;
  validUntil?: string;
  status: "current" | "superseded" | "expired" | "forgotten";
  replacedBy?: { id: string; text: string };
  confidence: number;
  recallCount: number;
  lastRecalledAt?: string;
  editedByUser?: string;
  quote: string;
  source: { sessionId: string; runId: string; messageId: string; place: string; link?: { kind: "bot"; botId: string } | { kind: "chat"; sessionId: string } };
};
export type LongTermStatus = { active: boolean; ingest: boolean; runs: number; episodes: number; facts: number; pending: number; consolidatedOn?: string; profile?: { text: string; at: string } };
export type SkillDetail = SkillView & { content: string; revision: string; files: { path: string; size: number }[] };

export type ScheduleInput = Pick<Schedule, "name" | "when" | "instruction"> & { script?: Schedule["script"] | null; enabled?: boolean; canAddOnce?: boolean };

export type PluginStatus = "active" | "disabled" | "degraded" | "failed";
export type PluginOrigin = { kind: "zip" | "git"; url?: string; ref?: string; path?: string; commit?: string; filename?: string; installedAt: string };
export type PluginLogLine = { at: string; level: "debug" | "info" | "warn" | "error"; message: string; data?: Record<string, unknown> };
export type PluginSettingField = ToolField & { defaultValue?: string | number | boolean };
export type PluginSettingsView = { fields: PluginSettingField[]; values: Record<string, unknown>; secrets: string[] };
export type PluginInfoView = {
  id: string;
  name: string;
  version: string;
  description?: string;
  source: { kind: "dir" | "external"; path: string };
  origin?: PluginOrigin;
  status: PluginStatus;
  error?: string;
  capabilities: string[];
  deniedCapabilities: string[];
  allowedBots?: string[];
  toolPolicies?: Record<string, ToolPolicy>;
  toolJudge?: { modelId?: string; guide?: string };
  registered: {
    toolDrivers: string[];
    prompts: string[];
    hooks: string[];
    pushSenders: string[];
    http: boolean;
    httpPublic: boolean;
    websocket: boolean;
  };
  ui?: {
    /** kind: "parts" は部品で作る画面（uiEntries には載らない） */
    pages: { id: string; label: string; icon?: string; kind?: "parts"; placement: "sidebar" }[];
    /** kind: "parts" は部品で作る設定タブ（ページ ID は "settings"） */
    settingsTab?: { label: string; kind?: "parts" };
  };
  uiEntries?: {
    /** HTML のページだけ */
    pages: Record<string, string>;
    settingsTab?: string;
  };
  settings?: PluginSettingsView;
};
export type PluginListResponse = { plugins: PluginInfoView[]; configError?: string; pluginsDir: string; configPath: string };

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

/**
 * 使用中（409）なら、サーバーの説明を見せて確かめてから force で消す。やめたら false
 */
export async function deleteUnlessUsed(del: (force: boolean) => Promise<void>, ask: (message: string) => boolean | Promise<boolean>): Promise<boolean> {
  try {
    await del(false);
  } catch (e) {
    if (!(e instanceof ApiError) || e.status !== 409) throw e;
    if (!(await ask(`${e.message}。割り当てを外して削除しますか？`))) return false;
    await del(true);
  }
  return true;
}

/** 環境ごとの通信と認証から、API の呼び出しを作る */
export function createApi(p: { http: HttpPort; auth: AuthPort }) {
  const url = (path: string) => p.http.baseUrl + path;

  const fail = (): never => {
    p.auth.unauthorized();
    throw new ApiError(401, "unauthorized", "ログインが必要です");
  };

  async function raw(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
    // フォームとファイルとバイト列は、そのまま送る
    const asIs = body instanceof FormData || body instanceof Blob || body instanceof Uint8Array;
    const res = await p.http.fetch(url(path), {
      method,
      credentials: p.http.credentials,
      headers: { ...(await p.auth.headers()), ...(body !== undefined && !asIs ? { "content-type": "application/json" } : {}), ...headers },
      body: asIs ? (body as FormData | Blob | Uint8Array<ArrayBuffer>) : body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401) fail();
    if (!res.ok) {
      let err: { code?: string; message?: string; details?: unknown } = {};
      try {
        err = ((await res.json()) as { error?: typeof err }).error ?? {};
      } catch {}
      throw new ApiError(res.status, err.code ?? "error", err.message ?? `HTTP ${res.status}`, err.details);
    }
    return res;
  }

  async function json<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await raw(method, path, body);
    return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
  }

  async function* streamRequest<T>(method: string, path: string, body: unknown, signal?: AbortSignal, onActivity?: () => void): AsyncGenerator<T> {
    const res = await p.http.fetch(url(path), {
      method,
      credentials: p.http.credentials,
      ...(signal ? { signal } : {}),
      headers: { ...(await p.auth.headers()), accept: "text/event-stream", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401) fail();
    if (!res.ok || !res.body) {
      let err: { code?: string; message?: string } = {};
      try {
        err = ((await res.json()) as { error?: typeof err }).error ?? {};
      } catch {}
      throw new ApiError(res.status, err.code ?? "error", err.message ?? `HTTP ${res.status}`);
    }
    yield* parseSSE<T>(res.body, onActivity);
  }

  return {
    me: () => json<Me>("GET", "/v1/me"),
    push: () => json<{ publicKey?: string; devices: PushDeviceView[]; kinds?: string[] }>("GET", "/v1/push"),
    registerPushDevice: (d: {
      target: { kind: "web"; endpoint: string; keys: { p256dh: string; auth: string } } | { kind: "fcm"; installId: string; token: string; key: string };
      label: string;
    }) => json<PushDeviceView>("POST", "/v1/push/devices", d),
    /** ファイルの最初の分（小さければ全部）を送る。plugin を付けると、そのプラグインのものになる（docs/uploads.md） */
    beginUpload: async (o: { name: string; size: number; mimeType: string; plugin?: string }, chunk: Blob | Uint8Array<ArrayBuffer>) => {
      const q = new URLSearchParams({ name: o.name, size: String(o.size), ...(o.plugin ? { plugin: o.plugin } : {}) });
      return (await raw("POST", `/v1/uploads?${q}`, chunk, { "content-type": o.mimeType || "application/octet-stream" })).json() as Promise<UploadInfo>;
    },
    /** 続きを送る。offset は受け取り済みの大きさ */
    appendUpload: async (id: string, offset: number, chunk: Blob | Uint8Array<ArrayBuffer>, plugin?: string) => {
      const q = new URLSearchParams({ offset: String(offset), ...(plugin ? { plugin } : {}) });
      return (await raw("PUT", `/v1/uploads/${enc(id)}?${q}`, chunk, { "content-type": "application/octet-stream" })).json() as Promise<UploadInfo>;
    },
    deleteUpload: (id: string, plugin?: string) => json<void>("DELETE", `/v1/uploads/${enc(id)}${plugin ? `?plugin=${enc(plugin)}` : ""}`),
    /** アプリ（WebView）でプラグインの画面を開く券。返る URL を WebView で開く */
    pluginUiTicket: (id: string, path: string) => json<{ url: string }>("POST", `/v1/plugins/${enc(id)}/ui-ticket`, { path }),
    deletePushDevice: (id: string) => json<void>("DELETE", `/v1/push/devices/${enc(id)}`),
    testPushDevice: (id: string) => json<{ ok: boolean; error?: string }>("POST", `/v1/push/devices/${enc(id)}/test`),
    notificationsSeen: (ids: string[]) => json<void>("POST", "/v1/notifications/seen", { ids }),
    logout: () => json<{ ok: boolean }>("POST", "/auth/logout"),

    settings: () => json<Settings>("GET", "/v1/settings"),
    updateSettings: (s: { timezone?: string; mainBotId?: string | null; approvalJudge?: Settings["approvalJudge"] | null; voice?: VoiceSettings | null }) => json<Settings>("PUT", "/v1/settings", s),

    tokens: () => json<{ tokens: ApiTokenView[] }>("GET", "/v1/tokens"),
    createToken: (label: string) => json<{ token: string; item: ApiTokenView }>("POST", "/v1/tokens", { label }),
    deleteToken: (id: string) => json<void>("DELETE", `/v1/tokens/${enc(id)}`),

    voiceStatus: () => json<VoiceStatus>("GET", "/v1/voice/status"),
    /** 省略した項目は今のまま、null の項目は設定を外す */
    updateVoiceConfig: (b: VoiceConfigPatch) => json<VoiceSettings>("PUT", "/v1/voice/config", b),
    focusVoices: () => json<FocusVoicesState>("GET", "/v1/voice/focus-voices"),
    /** アプリは expo-file-system の File（Blob として振る舞う）を渡す */
    addFocusVoice: (name: string, wav: Blob) => {
      const form = new FormData();
      form.set("name", name);
      form.set("file", wav, "voice.wav");
      return json<FocusVoice>("POST", "/v1/voice/focus-voices", form);
    },
    focusVoiceAudio: async (id: string) => (await raw("GET", `/v1/voice/focus-voices/${enc(id)}/audio`)).blob(),
    deleteFocusVoice: (id: string) => json<void>("DELETE", `/v1/voice/focus-voices/${enc(id)}`),
    restartSpeech: () => json<FocusVoicesState>("POST", "/v1/voice/focus-voices/restart"),
    voiceProviders: () => json<VoiceProviderStatus[]>("GET", "/v1/voice/providers"),
    createVoiceProvider: (b: VoiceProviderConfig) => json<VoiceProviderConfig>("POST", "/v1/voice/providers", b),
    updateVoiceProvider: (
      id: string,
      b: { name?: string; baseUrl?: string; defaultQuant?: "int8" | "int4"; yomiModelId?: string | null },
    ) => json<VoiceProviderConfig>("PUT", `/v1/voice/providers/${enc(id)}`, b),
    deleteVoiceProvider: (id: string, force = false) =>
      json<void>("DELETE", `/v1/voice/providers/${enc(id)}${force ? "?force=true" : ""}`),
    probeVoiceProvider: (id: string) => json<VoiceProviderStatus>("POST", `/v1/voice/providers/${enc(id)}/probe`),
    probeVoiceProviderConfig: (b: Partial<VoiceProviderConfig> & { kind: VoiceProviderKind }) =>
      json<VoiceProviderStatus>("POST", "/v1/voice/providers/probe", b),
    voiceModels: (q?: { task?: VoiceModelTask; providerId?: string }) => {
      const qs = new URLSearchParams();
      if (q?.task) qs.set("task", q.task);
      if (q?.providerId) qs.set("providerId", q.providerId);
      const suffix = qs.size ? `?${qs}` : "";
      return json<VoiceModelDescriptor[]>("GET", `/v1/voice/models${suffix}`);
    },
    /** アプリは expo-file-system の File（Blob として振る舞う）を渡す */
    uploadVoiceModel: (
      providerId: string,
      b: {
        file: Blob;
        filename?: string;
        id?: string;
        name?: string;
        task?: "tts" | "yomi" | "asr";
        voices?: string[];
        yomiModelId?: string;
      },
    ) => {
      const form = new FormData();
      if (b.filename) form.set("file", b.file, b.filename);
      else form.set("file", b.file);
      if (b.id?.trim()) form.set("id", b.id.trim());
      if (b.name?.trim()) form.set("name", b.name.trim());
      if (b.task) form.set("task", b.task);
      if (b.voices?.length) form.set("voices", JSON.stringify(b.voices));
      if (b.yomiModelId?.trim()) form.set("yomiModelId", b.yomiModelId.trim());
      return json<VoiceModelDescriptor>("POST", `/v1/voice/providers/${enc(providerId)}/models/upload`, form);
    },
    importVoiceModelFromUrl: (
      providerId: string,
      b: { url: string; id?: string; name: string; task?: "tts" | "yomi" | "asr"; voices?: string[]; yomiModelId?: string },
    ) => json<VoiceModelDescriptor>("POST", `/v1/voice/providers/${enc(providerId)}/models/import-url`, b),
    updateVoiceModel: (
      providerId: string,
      modelId: string,
      b: { name?: string; voices?: string[]; yomiModelId?: string | null },
    ) => json<VoiceModelDescriptor>("PATCH", `/v1/voice/providers/${enc(providerId)}/models/${enc(modelId)}`, b),
    /** 使用中なら 409。force なら、割り当てを外して削除する */
    deleteVoiceModel: (providerId: string, modelId: string, force = false) =>
      json<void>("DELETE", `/v1/voice/providers/${enc(providerId)}/models/${enc(modelId)}${force ? "?force=true" : ""}`),
    testVoice: (baseUrl?: string) => json<VoiceStatus>("POST", "/v1/voice/test", baseUrl ? { baseUrl } : {}),
    previewVoiceTts: async (b: {
      text: string;
      agentId?: string;
      providerId?: string;
      modelId?: string;
      baseUrl?: string;
      tts?: AgentVoiceConfig;
    }) => (await raw("POST", "/v1/voice/tts", { ...b, responseFormat: "wav" })).blob(),

    catalogProviders: () => json<CatalogProvider[]>("GET", "/v1/catalog/providers"),

    providers: () => json<ProviderConfig[]>("GET", "/v1/providers"),
    createProvider: (p: Partial<ProviderConfig>) => json<ProviderConfig>("POST", "/v1/providers", p),
    createProviderFromCatalog: (b: { catalog: string; id?: string; apiKeyEnv?: string }) => json<ProviderConfig>("POST", "/v1/providers/from-catalog", b),
    updateProvider: (id: string, p: Partial<ProviderConfig>) => json<ProviderConfig>("PUT", `/v1/providers/${enc(id)}`, p),
    deleteProvider: (id: string) => json<void>("DELETE", `/v1/providers/${enc(id)}`),
    setProviderSecret: (id: string, apiKey: string) => json<void>("PUT", `/v1/providers/${enc(id)}/secret`, { apiKey }),
    deleteProviderSecret: (id: string) => json<void>("DELETE", `/v1/providers/${enc(id)}/secret`),
    discover: (id: string, register?: "all" | string[]) => json<{ models: ModelCandidate[]; warning?: string }>("POST", `/v1/providers/${enc(id)}/discover`, register ? { register } : {}),
    testProvider: (id: string, model?: string) => json<TestResult>("POST", `/v1/providers/${enc(id)}/test${model ? `?model=${enc(model)}` : ""}`),

    models: () => json<ModelConfig[]>("GET", "/v1/models"),
    createModel: (m: Partial<ModelConfig>) => json<ModelConfig>("POST", "/v1/models", m),
    /** thinking は、省略すると今の値を残し、null で消す */
    updateModel: (id: string, m: Partial<Omit<ModelConfig, "thinking">> & { thinking?: ModelConfig["thinking"] | null }) => json<ModelConfig>("PUT", `/v1/models/${id.split("/").map(enc).join("/")}`, m),
    deleteModel: (id: string) => json<void>("DELETE", `/v1/models/${id.split("/").map(enc).join("/")}`),

    agents: () => json<AgentProfile[]>("GET", "/v1/agents"),
    createAgent: (a: AgentBody) => json<AgentProfile>("POST", "/v1/agents", a),
    updateAgent: (id: string, a: AgentBody) => json<AgentProfile>("PUT", `/v1/agents/${enc(id)}`, a),
    deleteAgent: (id: string) => json<void>("DELETE", `/v1/agents/${enc(id)}`),

    /** 道具に渡す秘密の値が、保存済みか。値は返らない */
    agentSecrets: (id: string) => json<{ name: string; saved: boolean }[]>("GET", `/v1/agents/${enc(id)}/tool-secrets`),
    setAgentSecret: (id: string, name: string, value: string) => json<void>("PUT", `/v1/agents/${enc(id)}/tool-secrets/${enc(name)}`, { value }),

    toolKinds: () => json<ToolKind[]>("GET", "/v1/tool-kinds"),
    toolProviders: () => json<ToolProviderView[]>("GET", "/v1/tool-providers"),
    createToolProvider: (p: Pick<ToolProviderView, "id" | "kind" | "name" | "config">) => json<ToolProviderView>("POST", "/v1/tool-providers", p),
    updateToolProvider: (id: string, p: Partial<Pick<ToolProviderView, "name" | "enabled" | "config" | "policies" | "sampling">> & { /** null ですべて */ expose?: string[] | null }) => json<ToolProviderView>("PUT", `/v1/tool-providers/${enc(id)}`, p),
    deleteToolProvider: (id: string) => json<void>("DELETE", `/v1/tool-providers/${enc(id)}`),
    setToolSecret: (id: string, name: string, value: string) => json<void>("PUT", `/v1/tool-providers/${enc(id)}/secrets/${enc(name)}`, { value }),
    refreshTools: (id: string) => json<ToolProviderView>("POST", `/v1/tool-providers/${enc(id)}/refresh`),
    /** returnTo: "app" なら、結果を Web の画面ではなくアプリ（app.karakuri.mobile:/tools-login?login=…）に返す */
    startToolLogin: (id: string, returnTo?: "web" | "app") => json<{ url: string }>("POST", `/v1/tool-providers/${enc(id)}/login`, returnTo ? { returnTo } : undefined),
    toolLogout: (id: string) => json<ToolProviderView>("DELETE", `/v1/tool-providers/${enc(id)}/login`),
    toolPrompts: (id: string) => json<ToolPrompt[]>("GET", `/v1/tool-providers/${enc(id)}/prompts`),
    toolPrompt: (id: string, name: string, args: Record<string, string>) => json<ToolPromptResult>("POST", `/v1/tool-providers/${enc(id)}/prompts/get`, { name, args }),
    completeToolPrompt: (id: string, q: { name: string; arg: string; value: string; args: Record<string, string> }) => json<string[]>("POST", `/v1/tool-providers/${enc(id)}/prompts/complete`, q),
    toolLogs: (id: string) => json<ToolLogLine[]>("GET", `/v1/tool-providers/${enc(id)}/logs`),
    plugins: () => json<PluginListResponse>("GET", "/v1/plugins"),
    /** アプリは expo-file-system の File（Blob として振る舞う）を渡す */
    installPluginZip: (file: Blob, replace = false) => {
      const form = new FormData();
      form.set("file", file);
      if (replace) form.set("replace", "true");
      return json<PluginInfoView>("POST", "/v1/plugins", form);
    },
    installPluginGit: (b: { gitUrl: string; ref?: string; path?: string; replace?: boolean }) => json<PluginInfoView>("POST", "/v1/plugins", b),
    updatePluginConfig: (id: string, b: { enabled?: boolean; denyCapabilities?: string[]; allowedBots?: string[]; toolPolicies?: Record<string, ToolPolicy>; toolJudge?: { modelId?: string; guide?: string } }) =>
      json<PluginInfoView>("PUT", `/v1/plugins/${enc(id)}`, b),
    updatePluginSettings: (id: string, b: { values?: Record<string, unknown>; secrets?: Record<string, string | null> }) =>
      json<{ plugin: PluginInfoView; refreshErrors: string[] }>("PUT", `/v1/plugins/${enc(id)}/settings`, b),
    updatePluginGit: (id: string) => json<PluginInfoView>("POST", `/v1/plugins/${enc(id)}/update`),
    deletePlugin: (id: string) => json<void>("DELETE", `/v1/plugins/${enc(id)}`),
    pluginPage: (id: string, page: string) => json<UiActionResult>("GET", `/v1/plugins/${enc(id)}/ui/${enc(page)}`),
    pluginPageAction: (id: string, page: string, req: UiActionRequest) => json<UiActionResult>("POST", `/v1/plugins/${enc(id)}/ui/${enc(page)}`, req),
    /** 会話のカードの操作 */
    cardAction: (messageId: string, req: CardActionRequest) => json<Pick<UiActionResult, "toast">>("POST", `/v1/messages/${enc(messageId)}/card`, req),
    pluginLogs: (id: string) => json<{ logs: PluginLogLine[] }>("GET", `/v1/plugins/${enc(id)}/logs`),
    appView: (id: string) => json<AppViewInfo>("GET", `/v1/apps/${enc(id)}`),
    /** 画面の中身。Web は iframe で直接読むので、アプリ（WebView）だけが使う */
    appFrame: async (id: string) => {
      const r = await raw("GET", `/v1/apps/${enc(id)}/frame`);
      return { html: await r.text(), csp: r.headers.get("content-security-policy") ?? "" };
    },
    allowApp: (id: string) => json<AppViewInfo>("POST", `/v1/apps/${enc(id)}/allow`),
    callAppTool: (id: string, body: { name: string; args: Record<string, unknown>; confirmed?: boolean }) => json<AppCallResult>("POST", `/v1/apps/${enc(id)}/tools`, body),
    toolOutput: async (id: string) => (await raw("GET", `/v1/tool-outputs/${enc(id)}`)).text(),

    remoteSkills: (id: string) => json<RemoteSkillView[]>("GET", `/v1/tool-providers/${enc(id)}/skills`),
    previewSkill: (id: string, uri: string) => json<SkillPreview>("GET", `/v1/tool-providers/${enc(id)}/skills/preview?uri=${enc(uri)}`),
    importSkill: (id: string, body: { uri: string; name: string; digest: string; replace?: boolean }) => json<SkillDetail & { skipped: string[] }>("POST", `/v1/tool-providers/${enc(id)}/skills/import`, body),
    skills: () => json<{ root: string; skills: SkillView[] }>("GET", "/v1/skills"),
    skill: (name: string) => json<SkillDetail>("GET", `/v1/skills/${enc(name)}`),
    createSkill: (name: string, content: string) => json<SkillDetail>("POST", "/v1/skills", { name, content }),
    /** 項目の名前が、スキルのフォルダからの相対パスになる */
    uploadSkill: (name: string, files: { path: string; file: Blob }[]) => {
      const form = new FormData();
      form.set("name", name);
      for (const f of files) form.set(f.path, f.file);
      return json<SkillDetail & { skipped: string[] }>("POST", "/v1/skills", form);
    },
    /** revision が今のものと違えば 409 */
    updateSkill: (name: string, content: string, revision: string) => json<SkillDetail>("PUT", `/v1/skills/${enc(name)}`, { content, revision }),
    deleteSkill: (name: string) => json<void>("DELETE", `/v1/skills/${enc(name)}`),
    /** text は、文字のファイルでなければ undefined */
    skillFile: async (name: string, path: string) => {
      const r = await raw("GET", skillFile(name, path));
      const isText = r.headers.get("content-type")?.startsWith("text/");
      return { text: isText ? await r.text() : undefined, etag: r.headers.get("etag") ?? undefined };
    },
    /** 文字はそのまま中身にする（JSON にしない） */
    putSkillFile: (name: string, path: string, data: Blob | Uint8Array<ArrayBuffer> | string, etag?: string) =>
      raw("PUT", skillFile(name, path), typeof data === "string" ? new TextEncoder().encode(data) : data, etag ? { "if-match": etag } : {}),
    deleteSkillFile: (name: string, path: string) => json<void>("DELETE", skillFile(name, path)),

    subscriptions: (bot: string) => json<SubscriptionView[]>("GET", `/v1/bots/${enc(bot)}/subscriptions`),
    addSubscription: (bot: string, s: { providerId: string; uri: string; instruction: string }) => json<SubscriptionView>("POST", `/v1/bots/${enc(bot)}/subscriptions`, s),
    updateSubscription: (bot: string, id: string, s: { uri?: string; instruction?: string; enabled?: boolean }) => json<SubscriptionView>("PUT", `/v1/bots/${enc(bot)}/subscriptions/${enc(id)}`, s),
    deleteSubscription: (bot: string, id: string) => json<void>("DELETE", `/v1/bots/${enc(bot)}/subscriptions/${enc(id)}`),
    toolResources: (id: string) => json<{ uri: string; name: string }[]>("GET", `/v1/tool-providers/${enc(id)}/resources`),
    questions: () => json<ToolQuestion[]>("GET", "/v1/questions"),
    answerQuestion: (id: string, action: "accept" | "decline", values?: Record<string, unknown>) => json<void>("POST", `/v1/questions/${enc(id)}`, { action, ...(values ? { values } : {}) }),
    allSchedules: () => json<ScheduleView[]>("GET", "/v1/schedules"),
    previewSchedule: (cron: string, timezone?: string) => json<{ runs: string[] }>("POST", "/v1/schedules/preview", { cron, ...(timezone ? { timezone } : {}) }),
    schedules: (bot: string) => json<ScheduleView[]>("GET", `/v1/bots/${enc(bot)}/schedules`),
    addSchedule: (bot: string, s: ScheduleInput) => json<ScheduleView>("POST", `/v1/bots/${enc(bot)}/schedules`, s),
    updateSchedule: (bot: string, id: string, s: Partial<ScheduleInput>) => json<ScheduleView>("PUT", `/v1/bots/${enc(bot)}/schedules/${enc(id)}`, s),
    deleteSchedule: (bot: string, id: string) => json<void>("DELETE", `/v1/bots/${enc(bot)}/schedules/${enc(id)}`),
    runSchedule: (bot: string, id: string) => json<ScheduleRun>("POST", `/v1/bots/${enc(bot)}/schedules/${enc(id)}/run`),
    confirmSchedule: (bot: string, id: string, instruction: string) => json<ScheduleView>("POST", `/v1/bots/${enc(bot)}/schedules/${enc(id)}/confirm`, { instruction }),
    scheduleRuns: (bot: string, id: string) => json<ScheduleRunView[]>("GET", `/v1/bots/${enc(bot)}/schedules/${enc(id)}/runs`),

    approvals: () => json<ToolApproval[]>("GET", "/v1/approvals"),
    /** remember は approval.remember の番号 */
    decideApproval: (id: string, decision: "approve" | "deny", o: { note?: string; remember?: number } = {}) => json<DecidedApproval>("POST", `/v1/approvals/${enc(id)}`, { decision, ...o }),
    askApproval: (id: string, text: string) => json<ToolApproval>("POST", `/v1/approvals/${enc(id)}`, { decision: "question", text }),

    groups: () => json<BotGroup[]>("GET", "/v1/groups"),
    createGroup: (name: string) => json<BotGroup>("POST", "/v1/groups", { name }),
    updateGroup: (id: string, b: { name?: string; order?: number; leadBotId?: string | null }) => json<BotGroup>("PATCH", `/v1/groups/${enc(id)}`, b),
    deleteGroup: (id: string) => json<void>("DELETE", `/v1/groups/${enc(id)}`),

    bots: () => json<BotView[]>("GET", "/v1/bots"),
    createBot: (a: AgentBody) => json<AgentProfile>("POST", "/v1/bots", a),
    updateBot: (id: string, a: AgentBody) => json<AgentProfile>("PUT", `/v1/bots/${enc(id)}`, a),
    abortAllBots: () => json<{ aborted: number; cancelled: number }>("POST", "/v1/bots/abort-all"),
    botChat: (id: string) => json<BotChat>("GET", `/v1/bots/${enc(id)}/chat`),
    /** before はそれより前の 1 ページ、through はそのメッセージから最新まで */
    botMessages: (id: string, o: { before?: string; through?: string } = {}) =>
      json<{ messages: ChatMessage[]; hasMore: boolean }>(
        "GET",
        `/v1/bots/${enc(id)}/chat/messages${o.before ? `?before=${enc(o.before)}` : o.through ? `?through=${enc(o.through)}` : ""}`,
      ),
    /** 会話の中身を言葉で探す。nsfw は NSFW の印が付いたチャットも探すか */
    search: (q: string, nsfw: boolean) => json<{ hits: ConversationHit[] }>("GET", `/v1/search?q=${enc(q)}${nsfw ? "&nsfw=1" : ""}`),
    /** 入力中の下書き。長期記憶を先に探しておく。失敗しても気にしない */
    draftBot: (id: string, text: string) => json<void>("POST", `/v1/bots/${enc(id)}/chat/draft`, { text }),
    draftSession: (id: string, text: string) => json<void>("POST", `/v1/sessions/${enc(id)}/draft`, { text }),
    sendBot: (id: string, input: BotSendInput) => json<{ inboxId: string; status: string; runId?: string }>("POST", `/v1/bots/${enc(id)}/chat/messages`, wire(input)),
    abortBot: (id: string) => json<{ aborted: boolean }>("POST", `/v1/bots/${enc(id)}/chat/abort`),
    readBot: (id: string) => json<void>("POST", `/v1/bots/${enc(id)}/chat/read`),
    resetBot: (id: string) => json<void>("POST", `/v1/bots/${enc(id)}/chat/reset`),

    jobs: (bot: string) => json<ToolJob[]>("GET", `/v1/bots/${enc(bot)}/jobs`),
    job: (bot: string, id: string) => json<ToolJob>("GET", `/v1/bots/${enc(bot)}/jobs/${enc(id)}`),
    stopJob: (bot: string, id: string) => json<ToolJob>("POST", `/v1/bots/${enc(bot)}/jobs/${enc(id)}/stop`),

    /** ファイラー（作業フォルダと共有フォルダ）。path は根からの相対で、根は "" */
    files: (area: FileArea, path = "") => json<WorkspaceListing>("GET", `${workspaceRoute(area)}?path=${enc(path)}`),
    /** text は、文字のファイルでなければ undefined */
    fileContent: async (area: FileArea, path: string) => {
      const r = await raw("GET", workspaceFileUrl(area, path));
      const mimeType = r.headers.get("content-type") ?? "application/octet-stream";
      return { mimeType, text: mimeType.startsWith("text/") ? await r.text() : undefined, etag: r.headers.get("etag") ?? undefined };
    },
    /** 文字はそのまま中身にする。etag を渡すと、開いた後にほかが変えていれば 409。create なら、すでにあるときに 409 */
    putFile: async (area: FileArea, path: string, data: Blob | Uint8Array<ArrayBuffer> | string, o: { etag?: string; create?: boolean } = {}) => {
      const r = await raw("PUT", workspaceFileUrl(area, path), typeof data === "string" ? new TextEncoder().encode(data) : data, {
        ...(o.etag ? { "if-match": o.etag } : {}),
        ...(o.create ? { "if-none-match": "*" } : {}),
      });
      return { ...((await r.json()) as { path: string; revision: string }), etag: r.headers.get("etag") ?? undefined };
    },
    makeFolder: (area: FileArea, path: string) => json<{ path: string }>("POST", `${workspaceRoute(area)}/folder`, { path }),
    moveFile: (area: FileArea, from: string, to: string) => json<{ path: string }>("POST", `${workspaceRoute(area)}/move`, { from, to }),
    deleteFile: (area: FileArea, path: string) => json<void>("DELETE", `${workspaceRoute(area)}?path=${enc(path)}`),

    shares: (group: string) => json<ShareView[]>("GET", `/v1/groups/${enc(group)}/shares`),
    /** to の null はグループの全員 */
    updateShare: (group: string, id: string, b: { to?: string[] | null; access?: Share["access"] }) => json<ShareView>("PATCH", `/v1/groups/${enc(group)}/shares/${enc(id)}`, b),
    endShare: (group: string, id: string) => json<void>("DELETE", `/v1/groups/${enc(group)}/shares/${enc(id)}`),

    memory: (bot: string) => json<MemoryItem[]>("GET", `/v1/bots/${enc(bot)}/memory`),
    addMemory: (bot: string, b: { text: string; due?: string }) => json<MemoryItem>("POST", `/v1/bots/${enc(bot)}/memory`, b),
    updateMemory: (bot: string, id: string, b: { text?: string; due?: string | null }) => json<MemoryItem>("PATCH", `/v1/bots/${enc(bot)}/memory/${enc(id)}`, b),
    deleteMemory: (bot: string, id: string) => json<void>("DELETE", `/v1/bots/${enc(bot)}/memory/${enc(id)}`),
    refreshMemory: (bot: string) => json<unknown>("POST", `/v1/bots/${enc(bot)}/memory/refresh`),
    memoryRevisions: (bot: string) => json<MemoryRevision[]>("GET", `/v1/bots/${enc(bot)}/memory/revisions`),
    restoreMemory: (bot: string, rev: string) => json<MemoryItem[]>("POST", `/v1/bots/${enc(bot)}/memory/revisions/${enc(rev)}/restore`),

    longTermStatus: () => json<LongTermStatus>("GET", "/v1/long-term-memory"),
    longTermFacts: (state: "current" | "past") => json<LongTermFact[]>("GET", `/v1/long-term-memory/facts?state=${state}`),
    editLongTermFact: (id: string, text: string) => json<LongTermFact>("PATCH", `/v1/long-term-memory/facts/${enc(id)}`, { text }),
    forgetLongTermFact: (id: string) => json<LongTermFact>("POST", `/v1/long-term-memory/facts/${enc(id)}/forget`),
    restoreLongTermFact: (id: string) => json<LongTermFact>("POST", `/v1/long-term-memory/facts/${enc(id)}/restore`),

    sessions: () => json<Session[]>("GET", "/v1/sessions"),
    session: (id: string) => json<SessionDetail>("GET", `/v1/sessions/${enc(id)}`),
    createSession: (b: { title?: string; override?: ModelOverride } = {}) => json<Session>("POST", "/v1/sessions", b),
    updateSession: (id: string, b: { title?: string; override?: ModelOverride | null; nsfw?: boolean }) => json<Session>("PATCH", `/v1/sessions/${enc(id)}`, b),
    deleteSession: (id: string) => json<void>("DELETE", `/v1/sessions/${enc(id)}`),
    messages: (id: string) => json<ChatMessage[]>("GET", `/v1/sessions/${enc(id)}/messages`),
    abort: (id: string) => json<{ aborted: boolean }>("POST", `/v1/sessions/${enc(id)}/abort`),

    /** 送信して SSE を返す */
    send: (id: string, input: UserInput, signal?: AbortSignal) => streamRequest<RunEvent>("POST", `/v1/sessions/${enc(id)}/messages`, wire(input), signal),
    /** 実行中の run に繋ぎ直す */
    runEvents: (runId: string, signal?: AbortSignal) => streamRequest<RunEvent>("GET", `/v1/runs/${enc(runId)}/events`, undefined, signal),
    /** すべての Bot とチャットのイベント。最初に空のデータ（ready）が届く */
    events: (signal: AbortSignal, onActivity: () => void) => streamRequest<ServerEvent | Record<string, never>>("GET", "/v1/events", undefined, signal, onActivity),
  };
}

export type Api = ReturnType<typeof createApi>;

const enc = encodeURIComponent;

/** 送る形にする。付けた画像は ID だけにする */
function wire<T extends UserInput>({ attachments, ...rest }: T) {
  return { ...rest, ...(attachments?.length ? { attachments: attachments.map((a) => a.id) } : {}) };
}
const workspaceRoute = (area: FileArea) => (typeof area === "string" ? `/v1/agents/${enc(area)}/files` : `/v1/groups/${enc(area.groupId)}/files`);
/** ファイラーのファイルの中身の場所（サーバーからの相対）。画像の表示や保存に使う */
export const workspaceFileUrl = (area: FileArea, path: string, download = false) => `${workspaceRoute(area)}/content?path=${enc(path)}${download ? "&download" : ""}`;
const skillFile = (name: string, path: string) => `/v1/skills/${enc(name)}/files/${path.split("/").map(enc).join("/")}`;
