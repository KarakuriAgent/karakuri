import { Agent, type AgentEvent, type AgentMessage } from "@mariozechner/pi-agent-core";
import type { Message, streamSimple } from "@mariozechner/pi-ai";
import {
  addUsage,
  AsyncQueue,
  emptyUsage,
  randomIds,
  type AgentEngine,
  type ChatMessage,
  type IdGenerator,
  type InputConsumedEvent,
  type RunEvent,
  type RunHandle,
  type RunRequest,
  type RunResult,
} from "@karakuri/core";
import { Compactor } from "./compaction.js";
import { ENGINE_ID, fromPiMessage, toPiMessages, toPiModel, toPiTool } from "./mappers.js";
import { streamModel } from "./stream.js";

export interface PiAgentEngineOptions {
  ids?: IdGenerator;
  /** テスト等で streamFn を差し替える */
  streamFn?: typeof streamSimple;
}

/**
 * pi-agent-core の Agent を 1 実行ごとに作って使い捨てる。
 * 履歴は毎回 RunRequest から復元するので、エンジン自体は状態を持たない。
 */
export class PiAgentEngine implements AgentEngine {
  readonly id = ENGINE_ID;
  private readonly ids: IdGenerator;
  private readonly baseStream: typeof streamSimple;

  constructor(opts: PiAgentEngineOptions = {}) {
    this.ids = opts.ids ?? randomIds;
    this.baseStream = opts.streamFn ?? streamModel;
  }

  start(req: RunRequest): RunHandle {
    const { spec, runId, sessionId } = req;
    const queue = new AsyncQueue<RunEvent | InputConsumedEvent>();
    const params = spec.params;
    const baseStream = this.baseStream;

    const piModel = toPiModel(spec.model, spec.provider);
    const tools = spec.tools.map((t) => toPiTool(t, { runId, sessionId }));
    // 保存済みのメッセージの ID（compact の境目に使う）。履歴の分は元のメッセージから、この実行の分は届いたときに付ける
    const ids = new WeakMap<AgentMessage, string>();
    const summaries = new WeakSet<AgentMessage>();
    const messages = req.history.flatMap((m) =>
      toPiMessages([m], piModel).map((p) => {
        if (m.meta.compacted) summaries.add(p);
        else ids.set(p, m.id);
        return p;
      }),
    );
    const compactor = req.compaction
      ? new Compactor({
          compaction: req.compaction,
          systemPrompt: spec.systemPrompt,
          tools,
          maxOutput: params.maxTokens ?? spec.model.maxTokens,
          idOf: (m) => ids.get(m),
          isSummary: (m) => summaries.has(m),
          // 普段の応答とまったく同じ設定で送る（思考の設定を変えるとキャッシュが効かない）
          call: async (context, maxTokens, signal) =>
            baseStream(piModel, context, {
              ...(spec.thinkingLevel !== "off" ? { reasoning: spec.thinkingLevel } : {}),
              sessionId,
              apiKey: await spec.getApiKey(),
              ...(params.temperature !== undefined ? { temperature: params.temperature } : {}),
              maxTokens: Math.min(spec.model.maxTokens, maxTokens),
              ...(signal ? { signal } : {}),
            }).result(),
          onCompacting: () => queue.push({ type: "context.compacting", runId }),
          onCompacted: (r) => queue.push({ type: "context.compacted", runId, ...r }),
        })
      : undefined;
    const agent = new Agent({
      initialState: {
        systemPrompt: spec.systemPrompt,
        model: piModel,
        thinkingLevel: spec.thinkingLevel,
        tools,
        messages,
      },
      ...(compactor ? { transformContext: (m: AgentMessage[], signal?: AbortSignal) => compactor.transform(m, signal) } : {}),
      getApiKey: () => spec.getApiKey(),
      streamFn: (model, context, options) =>
        baseStream(model, context, {
          ...options,
          ...(params.temperature !== undefined ? { temperature: params.temperature } : {}),
          ...(params.maxTokens !== undefined ? { maxTokens: params.maxTokens } : {}),
        }),
      sessionId,
      beforeToolCall: spec.hooks.beforeToolCall
        ? async (ctx) => (await spec.hooks.beforeToolCall!({ name: ctx.toolCall.name, args: ctx.args, callId: ctx.toolCall.id })) ?? undefined
        : undefined,
      afterToolCall: spec.hooks.afterToolCall
        ? async (ctx) =>
            (await spec.hooks.afterToolCall!({
              name: ctx.toolCall.name,
              args: ctx.args,
              callId: ctx.toolCall.id,
              result: { content: ctx.result.content, details: ctx.result.details, isError: ctx.isError },
            })) ?? undefined
        : undefined,
    });

    // pi は steer したオブジェクトをそのまま通知してくるので、同一性で対応付ける
    const steered = new Map<AgentMessage, string>();
    const produced: ChatMessage[] = [];
    let usage = emptyUsage();
    let currentAssistantId: string | undefined;

    const toChat = (msg: AgentMessage, id: string) =>
      fromPiMessage(msg as Message, { id, sessionId, runId, modelId: spec.model.id, thinkingLevel: spec.thinkingLevel, createdAt: new Date().toISOString() });

    agent.subscribe((e: AgentEvent) => {
      switch (e.type) {
        case "message_start":
          if ((e.message as Message).role === "assistant") {
            currentAssistantId = this.ids.next("msg");
            queue.push({ type: "message.started", runId, messageId: currentAssistantId, role: "assistant" });
          }
          break;
        case "message_update": {
          if (!currentAssistantId) break;
          const ev = e.assistantMessageEvent;
          if (ev.type === "text_delta") queue.push({ type: "text.delta", runId, messageId: currentAssistantId, delta: ev.delta });
          else if (ev.type === "thinking_delta") queue.push({ type: "thinking.delta", runId, messageId: currentAssistantId, delta: ev.delta });
          break;
        }
        case "message_end": {
          const role = (e.message as Message).role;
          if (role === "user") {
            const inputId = steered.get(e.message);
            if (inputId) {
              steered.delete(e.message);
              queue.push({ type: "input.consumed", inputId });
            } else if (req.compaction) ids.set(e.message, req.compaction.inputMessageId);
            break;
          }
          const id = role === "assistant" ? (currentAssistantId ?? this.ids.next("msg")) : this.ids.next("msg");
          if (role === "assistant") currentAssistantId = undefined;
          const chat = toChat(e.message, id);
          if (!chat) break;
          ids.set(e.message, id);
          produced.push(chat);
          if (chat.meta.usage) usage = addUsage(usage, chat.meta.usage);
          queue.push({ type: "message.completed", runId, message: chat });
          break;
        }
        case "tool_execution_start":
          queue.push({ type: "tool.started", runId, callId: e.toolCallId, name: e.toolName, args: e.args });
          break;
        case "tool_execution_update":
          queue.push({ type: "tool.updated", runId, callId: e.toolCallId, partial: { content: e.partialResult?.content ?? [] } });
          break;
        case "tool_execution_end":
          queue.push({ type: "tool.completed", runId, callId: e.toolCallId, result: { content: e.result?.content ?? [] }, isError: e.isError });
          break;
      }
    });

    let abortRequested = false;
    const done: Promise<RunResult> = (async () => {
      try {
        const images = req.input.images?.map((i) => ({ type: "image" as const, mimeType: i.mimeType, data: i.data }));
        await agent.prompt(req.input.text, images);
        const last = [...produced].reverse().find((m) => m.role === "assistant");
        const stop = last?.meta.stopReason;
        // 応答が 1 つもないのは、モデルを呼ぶ前に失敗したとき（API キーが読めないなど）。成功として扱わない
        if (!last && !abortRequested) return { messages: produced, usage, error: agent.state.errorMessage ?? "モデルから応答がありませんでした" };
        return {
          messages: produced,
          usage,
          aborted: stop === "aborted" || (!last && abortRequested) || undefined,
          error: stop === "error" ? (last?.meta.error ?? agent.state.errorMessage ?? "unknown error") : undefined,
        };
      } catch (e) {
        return { messages: produced, usage, error: (e as Error).message };
      } finally {
        queue.close();
      }
    })();

    return {
      events: queue,
      abort: () => {
        abortRequested = true;
        agent.abort();
      },
      steer: (inputId, input) => {
        const message: AgentMessage = {
          role: "user",
          content: [{ type: "text", text: input.text }, ...(input.images ?? []).map((i) => ({ type: "image" as const, mimeType: i.mimeType, data: i.data }))],
          timestamp: Date.now(),
        };
        steered.set(message, inputId);
        agent.steer(message);
      },
      done,
    };
  }
}
