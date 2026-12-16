import { invalid, notFound } from "../domain/errors.js";
import type { AgentProfile, ProviderConfig } from "../domain/types.js";
import type {
  HookProvider,
  PromptContributor,
  ResolveContext,
  ResolvedAgentSpec,
  RunHooks,
  SecretStore,
  Stores,
  ToolProvider,
  ToolSpec,
} from "../ports/index.js";

export const providerSecretRef = (providerId: string) => `provider:${providerId}`;

export interface SpecBuilderDeps {
  stores: Stores;
  toolProviders?: ToolProvider[];
  promptContributors?: PromptContributor[];
  hookProviders?: HookProvider[];
  env?: Record<string, string | undefined>;
}

/** 呼び出し側が実行ごとに足すもの（Bot 間の送信など、設定の割り当てに依らないもの） */
export interface SpecExtras {
  tools?: ToolSpec[];
  prompt?: string;
}

/**
 * AgentProfile と各種設定から、エンジンに渡す ResolvedAgentSpec を組み立てる。
 * 実行のたびに解決するので、設定変更は次のメッセージから反映される。
 */
export class AgentSpecBuilder {
  constructor(private readonly deps: SpecBuilderDeps) {}

  async resolve(agent: AgentProfile, sessionId: string, extras: SpecExtras = {}): Promise<ResolvedAgentSpec> {
    const { stores } = this.deps;
    const model = await stores.models.get(agent.modelId);
    if (!model) throw notFound("model", agent.modelId);
    const provider = await stores.providers.get(model.providerId);
    if (!provider) throw notFound("provider", model.providerId);

    const ctx: ResolveContext = { agent, model, provider, sessionId };

    return {
      agentId: agent.id,
      model,
      provider,
      getApiKey: makeApiKeyResolver(provider, stores.secrets, this.deps.env ?? process.env),
      systemPrompt: await this.buildSystemPrompt(agent, ctx, extras.prompt),
      thinkingLevel: model.reasoning ? agent.thinkingLevel : "off",
      params: agent.params ?? {},
      tools: await this.collectTools(agent, ctx, extras.tools),
      hooks: await this.collectHooks(ctx),
    };
  }

  private async buildSystemPrompt(agent: AgentProfile, ctx: ResolveContext, extra?: string): Promise<string> {
    const sections = [agent.systemPrompt.trim()];
    for (const c of this.deps.promptContributors ?? []) {
      const s = await c.contribute(ctx);
      if (s?.trim()) sections.push(s.trim());
    }
    if (extra) sections.push(extra);
    return sections.filter(Boolean).join("\n\n");
  }

  private async collectTools(agent: AgentProfile, ctx: ResolveContext, extra: ToolSpec[] = []): Promise<ToolSpec[]> {
    const providers = new Map((this.deps.toolProviders ?? []).map((p) => [p.id, p]));
    const tools: ToolSpec[] = [...extra];
    const seen = new Set<string>(extra.map((t) => t.name));
    for (const binding of agent.tools) {
      const p = providers.get(binding.providerId);
      if (!p) throw invalid(`ツールプロバイダー '${binding.providerId}' は登録されていません`);
      for (const t of await p.listTools(ctx)) {
        if (binding.include && !binding.include.includes(t.name)) continue;
        if (binding.exclude?.includes(t.name)) continue;
        if (seen.has(t.name)) throw invalid(`ツール名 '${t.name}' が重複しています`);
        seen.add(t.name);
        tools.push(t);
      }
    }
    return tools;
  }

  private async collectHooks(ctx: ResolveContext): Promise<RunHooks> {
    const all = await Promise.all((this.deps.hookProviders ?? []).map((h) => h.hooks(ctx)));
    if (all.length === 0) return {};
    return {
      // 1 つでも block したら止める
      beforeToolCall: async (call) => {
        for (const h of all) {
          const r = await h.beforeToolCall?.(call);
          if (r?.block) return r;
        }
      },
      // 順に上書き
      afterToolCall: async (call) => {
        let result = call.result;
        for (const h of all) {
          const r = await h.afterToolCall?.({ ...call, result });
          if (r) result = { ...result, ...r };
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
