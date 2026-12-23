// karakuri のドメイン型 ⇔ pi の型 の変換（純粋関数のみ）
import type { AgentTool, AgentToolResult } from "@mariozechner/pi-agent-core";
import type {
  AssistantMessage,
  ImageContent,
  Message,
  Model,
  TextContent,
  ToolResultMessage,
  TSchema,
  Usage as PiUsage,
  UserMessage,
} from "@mariozechner/pi-ai";
import type { ChatMessage, ModelConfig, Part, ProviderConfig, ThinkingConfig, ThinkingLevel, ToolResult, ToolSpec, Usage } from "@karakuri/core";

export const ENGINE_ID = "pi";

const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

export function toPiModel(model: ModelConfig, provider: ProviderConfig): Model<string> {
  return {
    id: model.modelId,
    name: model.name ?? model.modelId,
    api: provider.kind,
    // カタログ由来なら pi 側のプロバイダー名を使う（環境変数のフォールバックや互換判定に効く）
    provider: provider.catalog ?? provider.id,
    baseUrl: provider.baseUrl,
    reasoning: model.reasoning || !!model.thinking,
    input: model.input,
    cost: model.cost ?? zeroCost,
    contextWindow: model.contextWindow,
    maxTokens: model.maxTokens,
    ...(provider.headers ? { headers: provider.headers } : {}),
    ...(model.thinking?.control === "effort" ? { thinkingLevelMap: { off: "none", ...model.thinking.levels } } : {}),
    ...(model.thinking || model.compat ? { compat: { ...thinkingCompat(model.thinking), ...model.compat } as never } : {}),
  };
}

const THINKING_FORMAT = { effort: "openai", toggle: "qwen", template: "qwen-chat-template" } as const;

function thinkingCompat(t: ThinkingConfig | undefined) {
  if (!t) return {};
  return {
    thinkingFormat: THINKING_FORMAT[t.control],
    supportsReasoningEffort: t.control === "effort",
    // pi は推論対応モデルのシステムプロンプトを developer で送るが、ローカルのモデルは対応していないことが多い
    supportsDeveloperRole: false,
  };
}

export function fromPiModel(m: Model<string>): Omit<ModelConfig, "id" | "providerId"> {
  return {
    modelId: m.id,
    name: m.name,
    contextWindow: m.contextWindow,
    maxTokens: m.maxTokens,
    reasoning: m.reasoning,
    input: m.input,
    cost: m.cost,
    ...(m.compat ? { compat: m.compat as Record<string, unknown> } : {}),
  };
}

export function fromPiUsage(u: PiUsage | undefined): Usage | undefined {
  if (!u) return undefined;
  return {
    input: u.input,
    output: u.output,
    cacheRead: u.cacheRead,
    cacheWrite: u.cacheWrite,
    totalTokens: u.totalTokens,
    costUsd: u.cost?.total ?? 0,
  };
}

// ── messages: karakuri → pi ─────────────────────────────────

type TargetModel = Pick<Model<string>, "api" | "provider" | "id">;

const sameModel = (msg: AssistantMessage, target: TargetModel) =>
  msg.provider === target.provider && msg.api === target.api && msg.model === target.id;

/**
 * 履歴を pi の Message に戻す。pi が保存したものは native をそのまま使う。
 * ただし別モデルの思考（thinking）は、pi-ai が平文 text に変換して他社 API の拒否（reasoning_extraction）や
 * コンテキスト汚染を起こすため、モデルが変わったターンでは落とす。
 */
export function toPiMessages(history: ChatMessage[], target?: TargetModel): Message[] {
  return history.flatMap((m): Message[] => {
    if (m.meta.call) return [];
    if (m.native?.engine === ENGINE_ID) {
      const msg = m.native.payload as Message;
      if (target && msg.role === "assistant" && !sameModel(msg, target)) {
        const content = msg.content.filter((b) => b.type !== "thinking");
        return content.length ? [{ ...msg, content }] : [];
      }
      return [msg];
    }
    const timestamp = Date.parse(m.createdAt) || Date.now();
    switch (m.role) {
      case "user": {
        const content = m.parts.flatMap(toUserContent);
        return [{ role: "user", content, timestamp } satisfies UserMessage];
      }
      case "assistant": {
        const content = m.parts.flatMap((p): AssistantMessage["content"] => {
          if (p.type === "text") return [{ type: "text", text: p.text }];
          if (p.type === "thinking" && !target) return [{ type: "thinking", thinking: p.text }];
          if (p.type === "toolCall") return [{ type: "toolCall", id: p.callId, name: p.name, arguments: (p.args ?? {}) as Record<string, unknown> }];
          return [];
        });
        if (target && content.length === 0) return [];
        return [
          {
            role: "assistant",
            content,
            api: "unknown",
            provider: "unknown",
            model: m.meta.modelId ?? "unknown",
            usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { ...zeroCost, total: 0 } },
            stopReason: (m.meta.stopReason as AssistantMessage["stopReason"]) ?? "stop",
            ...(m.meta.error ? { errorMessage: m.meta.error } : {}),
            timestamp,
          } satisfies AssistantMessage,
        ];
      }
      case "tool":
        return m.parts.flatMap((p): Message[] =>
          p.type === "toolResult"
            ? [
                {
                  role: "toolResult",
                  toolCallId: p.callId,
                  toolName: p.name,
                  content: p.content.flatMap(toUserContent),
                  isError: p.isError,
                  timestamp,
                } satisfies ToolResultMessage,
              ]
            : [],
        );
    }
  });
}

function toUserContent(p: Part): (TextContent | ImageContent)[] {
  if (p.type === "text") return [{ type: "text", text: p.text }];
  if (p.type === "image") return [{ type: "image", mimeType: p.mimeType, data: p.data }];
  return [];
}

// ── messages: pi → karakuri ─────────────────────────────────

export interface FromPiContext {
  id: string;
  sessionId: string;
  runId: string;
  modelId: string;
  thinkingLevel?: ThinkingLevel;
  createdAt: string;
}

export function fromPiMessage(msg: Message, ctx: FromPiContext): ChatMessage | undefined {
  const base = { id: ctx.id, sessionId: ctx.sessionId, createdAt: ctx.createdAt, native: { engine: ENGINE_ID, payload: msg } };
  switch (msg.role) {
    case "assistant":
      return {
        ...base,
        role: "assistant",
        parts: msg.content.map((c): Part => {
          if (c.type === "text") return { type: "text", text: c.text };
          if (c.type === "thinking") return { type: "thinking", text: c.thinking };
          return { type: "toolCall", callId: c.id, name: c.name, args: c.arguments };
        }),
        meta: {
          runId: ctx.runId,
          modelId: ctx.modelId,
          ...(ctx.thinkingLevel && ctx.thinkingLevel !== "off" ? { thinkingLevel: ctx.thinkingLevel } : {}),
          usage: fromPiUsage(msg.usage),
          stopReason: msg.stopReason,
          ...(msg.errorMessage ? { error: msg.errorMessage } : {}),
        },
      };
    case "toolResult":
      return {
        ...base,
        role: "tool",
        parts: [
          {
            type: "toolResult",
            callId: msg.toolCallId,
            name: msg.toolName,
            isError: msg.isError,
            content: msg.content.map((c): Part => (c.type === "text" ? { type: "text", text: c.text } : { type: "image", mimeType: c.mimeType, data: c.data })),
          },
        ],
        meta: { runId: ctx.runId },
      };
    default:
      return undefined; // user は core が保存する
  }
}

// ── tools ───────────────────────────────────────────────────

export function toPiTool(spec: ToolSpec, base: { runId: string; sessionId: string }): AgentTool<TSchema, unknown> {
  const toPiResult = (r: ToolResult): AgentToolResult<unknown> => ({ content: r.content, details: r.details ?? {}, ...(r.endTurn ? { terminate: true } : {}) });
  return {
    name: spec.name,
    label: spec.label ?? spec.name,
    description: spec.description,
    // TypeBox のスキーマは JSON Schema 互換なので、MCP 等の JSON Schema をそのまま渡す
    parameters: spec.inputSchema as unknown as TSchema,
    execute: async (callId, params, signal, onUpdate) => {
      const r = await spec.execute(params, {
        ...base,
        callId,
        signal,
        onUpdate: onUpdate ? (p) => onUpdate(toPiResult(p)) : undefined,
      });
      // pi の約束: 失敗は throw で表す
      if (r.isError) throw new Error(r.content.map((c) => (c.type === "text" ? c.text : "[image]")).join("\n") || "tool error");
      return toPiResult(r);
    },
  };
}
