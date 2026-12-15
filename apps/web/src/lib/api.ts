import type { AgentProfile, ChatMessage, ModelConfig, ProviderConfig, RunEvent, Session, Settings } from "@karakuri/core/types";
import type { CatalogProvider } from "@karakuri/core/ports";

export type { AgentProfile, ChatMessage, ModelConfig, ProviderConfig, RunEvent, Session, Settings, CatalogProvider };
export type ModelCandidate = Omit<ModelConfig, "id" | "providerId"> & { registered: boolean };
export type Me = { sub: string; email?: string; name?: string; via: string };
export type SessionDetail = Session & { activeRunId: string | null };
export type UserInput = { text: string; images?: { mimeType: string; data: string }[] };
export type TestResult = { modelId: string; ok: boolean; latencyMs: number; text?: string; error?: string };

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

export function redirectToLogin() {
  location.href = `/auth/login?returnTo=${encodeURIComponent(location.pathname + location.search)}`;
}

async function raw(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) {
    redirectToLogin();
    throw new ApiError(401, "unauthorized", "ログインが必要です");
  }
  if (!res.ok) {
    let err: { code?: string; message?: string; details?: unknown } = {};
    try {
      err = (await res.json()).error ?? {};
    } catch {}
    throw new ApiError(res.status, err.code ?? "error", err.message ?? `HTTP ${res.status}`, err.details);
  }
  return res;
}

async function json<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await raw(method, path, body);
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}

const enc = encodeURIComponent;

export const api = {
  me: () => json<Me>("GET", "/v1/me"),
  logout: () => json<{ ok: boolean }>("POST", "/auth/logout"),

  settings: () => json<Settings>("GET", "/v1/settings"),
  updateSettings: (s: { defaultAgentId?: string }) => json<Settings>("PUT", "/v1/settings", s),

  catalogProviders: () => json<CatalogProvider[]>("GET", "/v1/catalog/providers"),

  providers: () => json<ProviderConfig[]>("GET", "/v1/providers"),
  createProvider: (p: Partial<ProviderConfig>) => json<ProviderConfig>("POST", "/v1/providers", p),
  createProviderFromCatalog: (b: { catalog: string; id?: string; apiKeyEnv?: string }) => json<ProviderConfig>("POST", "/v1/providers/from-catalog", b),
  updateProvider: (id: string, p: Partial<ProviderConfig>) => json<ProviderConfig>("PUT", `/v1/providers/${enc(id)}`, p),
  deleteProvider: (id: string) => json<void>("DELETE", `/v1/providers/${enc(id)}`),
  setProviderSecret: (id: string, apiKey: string) => json<void>("PUT", `/v1/providers/${enc(id)}/secret`, { apiKey }),
  deleteProviderSecret: (id: string) => json<void>("DELETE", `/v1/providers/${enc(id)}/secret`),
  discover: (id: string, register?: "all" | string[]) => json<ModelCandidate[]>("POST", `/v1/providers/${enc(id)}/discover`, register ? { register } : {}),
  testProvider: (id: string, model?: string) => json<TestResult>("POST", `/v1/providers/${enc(id)}/test${model ? `?model=${enc(model)}` : ""}`),

  models: () => json<ModelConfig[]>("GET", "/v1/models"),
  createModel: (m: Partial<ModelConfig>) => json<ModelConfig>("POST", "/v1/models", m),
  updateModel: (id: string, m: Partial<ModelConfig>) => json<ModelConfig>("PUT", `/v1/models/${id.split("/").map(enc).join("/")}`, m),
  deleteModel: (id: string) => json<void>("DELETE", `/v1/models/${id.split("/").map(enc).join("/")}`),

  agents: () => json<AgentProfile[]>("GET", "/v1/agents"),
  createAgent: (a: Partial<AgentProfile>) => json<AgentProfile>("POST", "/v1/agents", a),
  updateAgent: (id: string, a: Partial<AgentProfile>) => json<AgentProfile>("PUT", `/v1/agents/${enc(id)}`, a),
  deleteAgent: (id: string) => json<void>("DELETE", `/v1/agents/${enc(id)}`),

  sessions: () => json<Session[]>("GET", "/v1/sessions"),
  session: (id: string) => json<SessionDetail>("GET", `/v1/sessions/${enc(id)}`),
  createSession: (b: { agentId?: string; title?: string }) => json<Session>("POST", "/v1/sessions", b),
  updateSession: (id: string, b: { agentId?: string; title?: string }) => json<Session>("PATCH", `/v1/sessions/${enc(id)}`, b),
  deleteSession: (id: string) => json<void>("DELETE", `/v1/sessions/${enc(id)}`),
  messages: (id: string) => json<ChatMessage[]>("GET", `/v1/sessions/${enc(id)}/messages`),
  abort: (id: string) => json<{ aborted: boolean }>("POST", `/v1/sessions/${enc(id)}/abort`),

  /** 送信して SSE を返す */
  send: (id: string, input: UserInput, signal?: AbortSignal) => streamRequest("POST", `/v1/sessions/${enc(id)}/messages`, input, signal),
  /** 実行中の run に繋ぎ直す */
  runEvents: (runId: string, signal?: AbortSignal) => streamRequest("GET", `/v1/runs/${enc(runId)}/events`, undefined, signal),
};

async function* streamRequest(method: string, path: string, body: unknown, signal?: AbortSignal): AsyncGenerator<RunEvent> {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    signal,
    headers: { accept: "text/event-stream", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) {
    redirectToLogin();
    throw new ApiError(401, "unauthorized", "ログインが必要です");
  }
  if (!res.ok || !res.body) {
    let err: { code?: string; message?: string } = {};
    try {
      err = (await res.json()).error ?? {};
    } catch {}
    throw new ApiError(res.status, err.code ?? "error", err.message ?? `HTTP ${res.status}`);
  }
  yield* parseSSE(res.body);
}

/** text/event-stream を RunEvent に分解する */
export async function* parseSSE(body: ReadableStream<Uint8Array>): AsyncGenerator<RunEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      let idx: number;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const data = block
          .split("\n")
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).replace(/^ /, ""))
          .join("\n");
        if (data) yield JSON.parse(data) as RunEvent;
      }
    }
  } finally {
    reader.releaseLock();
  }
}
