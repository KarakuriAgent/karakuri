import { invalid, notFound } from "../domain/errors.js";
import type { AgentProfile, ProviderConfig } from "../domain/types.js";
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

    const { ids, clock, logger } = this.deps;
    const runner = new ToolRunner({ outputs: stores.toolOutputs, files: stores.toolFiles, apps: { repo: stores.appViews, agentId: agent.id }, ids, clock, logger }, effectiveWindow(model, provider), this.deps.gate.open(agent.id), this.deps.interactions?.open(agent.id));

    return {
      agentId: agent.id,
      model,
      provider,
      getApiKey: makeApiKeyResolver(provider, stores.secrets, this.deps.env ?? process.env),
      systemPrompt: await this.buildSystemPrompt(agent, ctx, extras.prompt),
      thinkingLevel: model.reasoning ? agent.thinkingLevel : "off",
      params: agent.params ?? {},
      tools: (await this.collectTools(agent, extras.tools)).map((t) => runner.wrap(t)),
      resultMeta: runner.resultMeta,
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

  private async collectTools(agent: AgentProfile, extra: ToolSpec[] = []): Promise<ToolSpec[]> {
    const names = new Set(extra.map((t) => t.name));
    const selected = (await this.deps.tools?.collect(agent)) ?? [];
    const tools = [...extra, ...selected.filter((t) => !names.has(t.name))];
    const skill = await this.deps.skills?.tool(agent, tools.some((t) => t.name === "run_command"));
    return skill && !tools.some((t) => t.name === skill.name) ? [...tools, skill] : tools;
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
