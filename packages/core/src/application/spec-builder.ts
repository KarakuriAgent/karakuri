import { invalid, notFound } from "../domain/errors.js";
import { closestThinkingLevel, maxTurnsOf, normalizeModelOverride, type AgentProfile, type ModelOverride, type ProviderConfig } from "../domain/types.js";
import type {
  Clock,
  HookProvider,
  IdGenerator,
  Logger,
  PromptContributor,
  ResolveContext,
  ResolvedAgentSpec,
  RunHooks,
  SecretStore,
  Stores,
  ToolSpec,
} from "../ports/index.js";
import { effectiveWindow } from "./context-window.js";
import type { Interactions } from "./interactions.js";
import type { SkillService } from "./skill-service.js";
import { ToolRunner } from "./tool-runner.js";
import type { ToolGate } from "./tool-gate.js";
import type { ToolService } from "./tool-service.js";

export const providerSecretRef = (providerId: string) => `provider:${providerId}`;

export interface SpecBuilderDeps {
  stores: Stores;
  ids: IdGenerator;
  clock: Clock;
  logger: Logger;
  tools?: Pick<ToolService, "collect">;
  skills?: Pick<SkillService, "tool">;
  gate: ToolGate;
  interactions?: Interactions;
  promptContributors?: PromptContributor[] | (() => PromptContributor[]);
  hookProviders?: HookProvider[] | (() => HookProvider[]);
  env?: Record<string, string | undefined>;
}

/** 呼び出し側が実行ごとに足すもの（Bot 間の送信など、設定の割り当てに依らないもの） */
export interface SpecExtras {
  tools?: ToolSpec[];
  prompt?: string;
  override?: ModelOverride;
  /** override.modelId が削除済みなら override を無効化して既定モデルへ戻す（セッション保存分用） */
  fallbackMissingOverrideModel?: boolean;
}

/**
 * AgentProfile と各種設定から、エンジンに渡す ResolvedAgentSpec を組み立てる。
 * 実行のたびに解決するので、設定変更は次のメッセージから反映される。
 */
export class AgentSpecBuilder {
  constructor(private readonly deps: SpecBuilderDeps) {}

  async resolve(agent: AgentProfile, sessionId: string, extras: SpecExtras = {}): Promise<ResolvedAgentSpec> {
    const { stores } = this.deps;
    let override = normalizeModelOverride(extras.override);
    let model = override?.modelId ? await stores.models.get(override.modelId) : null;
    if (override?.modelId && !model) {
      if (!extras.fallbackMissingOverrideModel) throw notFound("model", override.modelId);
      // 削除済みモデルへのフォールバック時は、別モデル前提の思考レベルもリセットする
      override = undefined;
    }
    if (!model) {
      model = await stores.models.get(agent.modelId);
      if (!model) throw notFound("model", agent.modelId);
    }
    const provider = await stores.providers.get(model.providerId);
    if (!provider) throw notFound("provider", model.providerId);

    const ctx: ResolveContext = { agent, model, provider, sessionId };

    const { ids, clock, logger } = this.deps;
    // チャットは普段は会話を全部渡し、溢れそうなときだけ compact するので、モデル本来の長さを基準にする
    const window = agent.kind === "chat" ? model.contextWindow : effectiveWindow(model, provider);
    const runner = new ToolRunner({ outputs: stores.toolOutputs, files: stores.toolFiles, apps: { repo: stores.appViews, agentId: agent.id }, ids, clock, logger }, window, this.deps.gate.open(agent.id), this.deps.interactions?.open(agent.id));

    const rawParams = agent.params ?? {};
    const params =
      rawParams.maxTokens !== undefined && rawParams.maxTokens > model.maxTokens
        ? { ...rawParams, maxTokens: model.maxTokens }
        : rawParams;

    const maxTurns = maxTurnsOf(agent);
    return {
      agentId: agent.id,
      model,
      provider,
      getApiKey: makeApiKeyResolver(provider, stores.secrets, this.deps.env ?? process.env),
      systemPrompt: await this.buildSystemPrompt(agent, ctx, extras.prompt),
      thinkingLevel: closestThinkingLevel(model, override?.thinkingLevel ?? agent.thinkingLevel),
      params,
      ...(maxTurns ? { maxTurns } : {}),
      // 道具をプラグインが決めるモデルには、Bot の道具を渡さない（選択は残す）
      tools: provider.toolsBy ? [] : (await this.collectTools(agent, extras.tools)).map((t) => runner.wrap(t)),
      resultMeta: runner.resultMeta,
      hooks: await this.collectHooks(ctx),
    };
  }

  private async buildSystemPrompt(agent: AgentProfile, ctx: ResolveContext, extra?: string): Promise<string> {
    const sections = [agent.systemPrompt.trim()];
    const contributors = typeof this.deps.promptContributors === "function" ? this.deps.promptContributors() : (this.deps.promptContributors ?? []);
    for (const c of contributors) {
      try {
        const s = await c.contribute(ctx);
        if (s?.trim()) sections.push(s.trim());
      } catch (e) {
        this.deps.logger.warn("prompt contributor failed", { id: c.id, agentId: agent.id, error: String(e) });
      }
    }
    if (extra) sections.push(extra);
    return sections.filter(Boolean).join("\n\n");
  }

  private async collectTools(agent: AgentProfile, extra: ToolSpec[] = []): Promise<ToolSpec[]> {
    const names = new Set(extra.map((t) => t.name));
    const selected = (await this.deps.tools?.collect(agent)) ?? [];
    const tools = [...extra, ...selected.filter((t) => !names.has(t.name))];
    const skill = await this.deps.skills?.tool(agent, tools.some((t) => t.name === "run_command"));
    return skill && !tools.some((t) => t.name === skill.name) ? [...tools, skill] : tools;
  }

  private async collectHooks(ctx: ResolveContext): Promise<RunHooks> {
    const entries: { id: string; hooks: RunHooks }[] = [];
    const providers = typeof this.deps.hookProviders === "function" ? this.deps.hookProviders() : (this.deps.hookProviders ?? []);
    for (const h of providers) {
      try {
        entries.push({ id: h.id, hooks: await h.hooks(ctx) });
      } catch (e) {
        this.deps.logger.warn("hook provider init failed", { id: h.id, agentId: ctx.agent.id, error: String(e) });
        // 初期化に失敗したフックは、beforeToolCall を安全側（ブロック）に倒す
        entries.push({ id: h.id, hooks: { beforeToolCall: async () => ({ block: true, reason: `フック '${h.id}' の初期化に失敗しました` }) } });
      }
    }
    if (entries.length === 0) return {};
    return {
      // 1 つでも block したら止める。例外も安全側で止める
      beforeToolCall: async (call) => {
        for (const { id, hooks } of entries) {
          try {
            const r = await hooks.beforeToolCall?.(call);
            if (r?.block) return r;
          } catch (e) {
            this.deps.logger.warn("beforeToolCall hook failed", { id, tool: call.name, error: String(e) });
            return { block: true, reason: `フック '${id}' の実行に失敗しました` };
          }
        }
      },
      // 順に上書き。例外はログに残して元の結果を保つ
      afterToolCall: async (call) => {
        let result = call.result;
        for (const { id, hooks } of entries) {
          try {
            const r = await hooks.afterToolCall?.({ ...call, result });
            if (r) result = { ...result, ...r };
          } catch (e) {
            this.deps.logger.warn("afterToolCall hook failed", { id, tool: call.name, error: String(e) });
          }
        }
        return result;
      },
    };
  }
}

export function makeApiKeyResolver(
  provider: ProviderConfig,
  secrets: SecretStore,
  env: Record<string, string | undefined>,
): () => Promise<string | undefined> {
  return async () => {
    const stored = await secrets.get(providerSecretRef(provider.id));
    if (stored) return stored;
    if (provider.apiKeyEnv) return env[provider.apiKeyEnv];
    return undefined;
  };
}
