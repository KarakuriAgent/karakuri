import { conflict, invalid, notFound, upstream } from "../domain/errors.js";
import type { AgentInput, ModelInput, ProviderInput } from "../domain/schemas.js";
import { MAIN_GROUP_ID, type AgentProfile, type ToolBinding, type BotGroup, type ModelConfig, type ProviderConfig, type Settings } from "../domain/types.js";
import type { DiscoveredModel, ModelCatalog, Stores } from "../ports/index.js";
import { randomIds } from "../util/ids.js";
import { defaultTimezone } from "./message-format.js";
import { makeApiKeyResolver, providerSecretRef } from "./spec-builder.js";
import type { ToolService } from "./tool-service.js";
import { keepVoiceProviders, normalizeVoiceSettings } from "./voice-settings.js";

/** contextGuessed は、コンテキスト長がどこからも分からず共通の既定値を入れたもの（保存しない） */
export type ModelCandidate = Omit<ModelConfig, "id" | "providerId"> & { registered: boolean; contextGuessed?: true };
/** warning は、API から取れず組み込みカタログで代えた理由 */
export interface ModelCandidates {
  models: ModelCandidate[];
  warning?: string;
}

export const modelInternalId = (providerId: string, modelId: string) => `${providerId}/${modelId}`;

const MODEL_DEFAULTS: Pick<ModelConfig, "contextWindow" | "maxTokens" | "reasoning" | "input"> = { contextWindow: 32768, maxTokens: 8192, reasoning: false, input: ["text"] };

/** 優先順：プロバイダーが返した値 → 登録済みの値 → 組み込みカタログの値 → プロバイダーの既定値 → 共通の既定値 */
function mergeDiscovered(found: DiscoveredModel, current: ModelConfig | undefined, known: Omit<ModelConfig, "id" | "providerId"> | undefined, provider: ProviderConfig): Omit<ModelConfig, "id" | "providerId"> {
  const { id: _id, providerId: _p, ...saved } = current ?? { id: "", providerId: "" };
  const base = { name: found.modelId, ...MODEL_DEFAULTS, ...provider.modelDefaults, ...known, ...saved };
  const { thinking: reported, ...rest } = found;
  const { thinking: kept, ...merged } = { ...base, ...rest };
  const compat = { ...base.compat, ...found.compat };
  const thinking = reported === undefined ? kept : (reported ?? undefined);
  return { ...merged, ...(Object.keys(compat).length ? { compat } : {}), ...(thinking ? { thinking, reasoning: true } : {}) };
}

/** 何も決めていなければ、設定なしにそろえる */
function cleanJudge(j: AgentInput["approvalJudge"]): AgentProfile["approvalJudge"] {
  const r = { ...(j?.modelId !== undefined ? { modelId: j.modelId } : {}), ...(j?.guide ? { guide: j.guide } : {}) };
  return Object.keys(r).length ? r : undefined;
}

function cleanVoice(v: AgentInput["voice"]): AgentProfile["voice"] {
  if (!v) return undefined;
  const r: NonNullable<AgentProfile["voice"]> = {
    ...(v.providerId ? { providerId: v.providerId } : {}),
    ...(v.modelId ? { modelId: v.modelId } : {}),
    ...(v.voice?.trim() ? { voice: v.voice.trim() } : {}),
    ...(v.voiceCaption?.trim() ? { voiceCaption: v.voiceCaption.trim() } : {}),
    ...(v.instructions?.trim() ? { instructions: v.instructions.trim() } : {}),
    ...(v.speed !== undefined ? { speed: v.speed } : {}),
  };
  return Object.keys(r).length ? r : undefined;
}

/** 決まりを省略したら今のものを保つ（消えて緩むのを防ぐ）。選んでいない道具の分は捨てる */
function keepPolicies({ policies, settings: _settings, ...b }: ToolBinding, prev: AgentProfile | null): ToolBinding {
  const all = policies ?? prev?.tools.find((x) => x.providerId === b.providerId)?.policies ?? {};
  const kept = Object.entries(all).filter(([name]) => b.include.includes(name));
  return { ...b, ...(kept.length ? { policies: Object.fromEntries(kept) } : {}) };
}

/** Bot ごとの道具の設定。省略時は、どの道具にも設定がないものとして扱う */
export type AgentToolSettings = Pick<ToolService, "parseBinding" | "agentChanged">;

/** プロバイダー・モデル・エージェント・グループ・全体設定の管理 */
export class ConfigService {
  constructor(
    private readonly stores: Stores,
    private readonly catalog: ModelCatalog,
    private readonly env: Record<string, string | undefined> = process.env,
    private readonly tools?: AgentToolSettings,
  ) {}

  // ── providers ──────────────────────────────────────────

  async listProviders(): Promise<ProviderConfig[]> {
    return Promise.all((await this.stores.providers.list()).map((p) => this.withSecretFlag(p)));
  }

  async getProvider(id: string): Promise<ProviderConfig> {
    const p = await this.stores.providers.get(id);
    if (!p) throw notFound("provider", id);
    return this.withSecretFlag(p);
  }

  async putProvider(input: ProviderInput, extra: Partial<ProviderConfig> = {}): Promise<ProviderConfig> {
    const prev = await this.stores.providers.get(input.id);
    const next: ProviderConfig = { ...input, ...extra };
    if (prev?.autoSeeded && extra.autoSeeded === undefined) next.autoSeeded = prev.autoSeeded;
    delete next.hasApiKey;
    await this.stores.providers.upsert(next);
    return this.withSecretFlag(next);
  }

  /** 組み込みカタログから接続先を作る（anthropic なら kind と baseUrl を自動で埋める） */
  async createProviderFromCatalog(catalogName: string, id?: string, apiKeyEnv?: string): Promise<ProviderConfig> {
    const entry = this.catalog.listProviders().find((p) => p.catalog === catalogName);
    if (!entry) throw invalid(`カタログに '${catalogName}' はありません`);
    const providerId = id ?? catalogName;
    if (await this.stores.providers.get(providerId)) throw conflict(`provider '${providerId}' は既に存在します`);
    return this.putProvider({
      id: providerId,
      kind: entry.kind,
      baseUrl: entry.baseUrl,
      catalog: entry.catalog,
      apiKeyEnv: apiKeyEnv ?? entry.envKey,
    });
  }

  async deleteProvider(id: string): Promise<void> {
    const models = (await this.stores.models.list()).filter((m) => m.providerId === id);
    if (models.length > 0) {
      throw conflict(`provider '${id}' を使うモデルがあります: ${models.map((m) => m.id).join(", ")}`);
    }
    if (!(await this.stores.providers.delete(id))) throw notFound("provider", id);
    await this.stores.secrets.delete(providerSecretRef(id));
  }

  async setProviderSecret(id: string, apiKey: string): Promise<void> {
    await this.getProvider(id);
    await this.stores.secrets.set(providerSecretRef(id), apiKey);
  }

  async deleteProviderSecret(id: string): Promise<void> {
    await this.getProvider(id);
    await this.stores.secrets.delete(providerSecretRef(id));
  }

  /**
   * プロバイダーの API からモデル候補を取る。register 指定時は登録する。
   * 登録済みのモデルも、プロバイダーが返した項目はすべて上書きする。返さない項目は今の値を残す。
   * API から取れないときは、組み込みカタログがあればその一覧で代え、理由を warning で返す。
   */
  async discoverModels(providerId: string, register?: "all" | string[]): Promise<ModelCandidates> {
    const provider = await this.getProvider(providerId);
    const known = new Map((provider.catalog ? this.catalog.listModels(provider.catalog) : []).map((m) => [m.modelId, m]));
    let discovered: DiscoveredModel[];
    let warning: string | undefined;
    try {
      discovered = await this.catalog.discover(provider, await makeApiKeyResolver(provider, this.stores.secrets, this.env)());
    } catch (e) {
      const message = `モデル一覧の取得に失敗しました: ${(e as Error).message}`;
      if (known.size === 0) throw upstream(message);
      warning = message;
      discovered = [...known.keys()].map((modelId) => ({ modelId }));
    }
    const current = new Map((await this.stores.models.list()).map((m) => [m.id, m]));
    const existing = new Set(current.keys());
    const guessed = new Set<string>();
    const found = discovered.map((m) => {
      const saved = current.get(modelInternalId(providerId, m.modelId));
      const listed = known.get(m.modelId);
      if (!m.contextWindow && !saved && !listed && !provider.modelDefaults?.contextWindow) guessed.add(m.modelId);
      return mergeDiscovered(m, saved, listed, provider);
    });
    if (register) {
      const wanted = register === "all" ? found : found.filter((m) => register.includes(m.modelId));
      if (register !== "all") {
        const missing = register.filter((r) => !found.some((m) => m.modelId === r));
        if (missing.length) throw invalid(`候補にないモデルです: ${missing.join(", ")}`);
      }
      for (const m of wanted) {
        const id = modelInternalId(providerId, m.modelId);
        await this.stores.models.upsert({ ...m, id, providerId });
        existing.add(id);
      }
    }
    const models = found.map((m) => ({ ...m, registered: existing.has(modelInternalId(providerId, m.modelId)), ...(guessed.has(m.modelId) ? { contextGuessed: true as const } : {}) }));
    return { models, ...(warning ? { warning } : {}) };
  }

  /** 短い補完を 1 回投げて疎通を確認する */
  async testProvider(providerId: string, modelId?: string) {
    const provider = await this.getProvider(providerId);
    const models = (await this.stores.models.list()).filter((m) => m.providerId === providerId);
    const model = modelId ? models.find((m) => m.id === modelId || m.modelId === modelId) : models[0];
    if (!model) throw invalid(`provider '${providerId}' のモデルが登録されていません。先に discover してください`);
    const apiKey = await makeApiKeyResolver(provider, this.stores.secrets, this.env)();
    return { modelId: model.id, ...(await this.catalog.ping(provider, model, apiKey)) };
  }

  catalogProviders() {
    return this.catalog.listProviders();
  }

  catalogModels(catalogName: string) {
    if (!this.catalog.listProviders().some((p) => p.catalog === catalogName)) throw invalid(`カタログに '${catalogName}' はありません`);
    return this.catalog.listModels(catalogName);
  }

  private async withSecretFlag(p: ProviderConfig): Promise<ProviderConfig> {
    return { ...p, hasApiKey: await this.stores.secrets.has(providerSecretRef(p.id)) };
  }

  // ── models ─────────────────────────────────────────────

  listModels(): Promise<ModelConfig[]> {
    return this.stores.models.list();
  }

  async getModel(id: string): Promise<ModelConfig> {
    const m = await this.stores.models.get(id);
    if (!m) throw notFound("model", id);
    return m;
  }

  async putModel(input: ModelInput, idOverride?: string): Promise<ModelConfig> {
    await this.getProvider(input.providerId);
    const id = idOverride ?? input.id ?? modelInternalId(input.providerId, input.modelId);
    const { thinking: wanted, ...rest } = input;
    const thinking = wanted === undefined ? (await this.stores.models.get(id))?.thinking : (wanted ?? undefined);
    return this.stores.models.upsert({ ...rest, id, ...(thinking ? { thinking, reasoning: true } : {}) });
  }

  /** 思考の切り替え方を調べて、見つかれば保存する */
  async detectThinking(id: string) {
    const model = await this.getModel(id);
    const provider = await this.getProvider(model.providerId);
    if (provider.kind !== "openai-completions") throw invalid("思考の切り替え方の判定は、OpenAI 互換（openai-completions）のモデルだけに使えます");
    if (model.compat?.thinkingFormat) throw invalid("compat.thinkingFormat が設定されているモデルです。判定するには先に消してください");
    const apiKey = await makeApiKeyResolver(provider, this.stores.secrets, this.env)();
    const r = await this.catalog.detectThinking(provider, model, apiKey);
    if (!r.thinking && r.tried.every((t) => t.error)) throw upstream(`モデルの応答を得られませんでした: ${r.tried[0]?.error}`);
    if (r.thinking) await this.stores.models.upsert({ ...(await this.getModel(id)), thinking: r.thinking, reasoning: true });
    return r;
  }

  async deleteModel(id: string): Promise<void> {
    const users = (await this.stores.agents.list()).filter((a) => a.modelId === id);
    if (users.length) throw conflict(`model '${id}' を使うエージェントがあります: ${users.map((a) => a.id).join(", ")}`);
    if (!(await this.stores.models.delete(id))) throw notFound("model", id);
  }

  // ── agents ─────────────────────────────────────────────

  listAgents(): Promise<AgentProfile[]> {
    return this.stores.agents.list();
  }

  async getAgent(id: string): Promise<AgentProfile> {
    const a = await this.stores.agents.get(id);
    if (!a) throw notFound("agent", id);
    return a;
  }

  /** kind は作成時に決まり、後から変えられない。最初の 1 体がチャット用、以後は Bot になる */
  async putAgent(input: AgentInput, opts: { kind?: "bot" } = {}): Promise<AgentProfile> {
    await this.getModel(input.modelId);
    const prev = await this.stores.agents.get(input.id);
    if (opts.kind && prev && prev.kind !== opts.kind) throw conflict(`'${input.id}' はチャット用エージェントの ID です`);
    const kind = prev?.kind ?? opts.kind ?? ((await this.getChatAgent()) ? "bot" : "chat");
    const { groupId: wanted, avatar: icon, approvalJudge: judge, voice: rawVoice, maxTurns: turns, ...rest } = input;
    const maxTurns = turns === undefined ? prev?.maxTurns : (turns ?? undefined);
    const avatar = icon === undefined ? prev?.avatar : icon;
    const approvalJudge = judge === undefined ? prev?.approvalJudge : cleanJudge(judge);
    const voice = rawVoice === undefined ? prev?.voice : cleanVoice(rawVoice);
    // 変えていなければ確かめない。判定用のモデルを消した後でも、ほかの項目を保存できるように
    if (approvalJudge?.modelId && approvalJudge.modelId !== prev?.approvalJudge?.modelId) await this.getModel(approvalJudge.modelId);
    const groupId = wanted ?? prev?.groupId ?? MAIN_GROUP_ID;
    if (kind === "bot") {
      await this.getGroup(groupId);
      if (groupId !== MAIN_GROUP_ID && (await this.stores.settings.get()).mainBotId === input.id) {
        throw conflict("メインの Bot は、メイングループから移せません。先に別の Bot をメインにしてください");
      }
    }
    for (const b of input.tools ?? []) {
      if (!(await this.stores.toolProviders.get(b.providerId))) throw invalid(`道具の提供元 '${b.providerId}' は登録されていません`);
    }
    const tools = input.tools ? await Promise.all(input.tools.map((b) => this.binding(b, input.id, prev))) : (prev?.tools ?? []);
    const next = await this.stores.agents.upsert({
      ...rest,
      tools,
      skills: [...new Set(input.skills ?? prev?.skills ?? [])],
      kind,
      ...(avatar ? { avatar } : {}),
      ...(approvalJudge ? { approvalJudge } : {}),
      ...(voice ? { voice } : {}),
      ...(maxTurns !== undefined ? { maxTurns } : {}),
      ...(kind === "bot" ? { groupId } : {}),
      description: input.description ?? prev?.description,
      messaging: input.messaging ?? prev?.messaging ?? true,
      notify: input.notify ?? prev?.notify,
    });
    if (prev?.groupId && prev.groupId !== next.groupId) await this.clearGroupLead(prev.groupId, next.id);
    await this.tools?.agentChanged(prev, next);
    return next;
  }

  /** 設定を省略したら今のものを保つ（古い画面から保存しても、使える場所が変わらないように） */
  private async binding(b: ToolBinding, agentId: string, prev: AgentProfile | null): Promise<ToolBinding> {
    const cur = prev?.tools.find((x) => x.providerId === b.providerId)?.settings;
    const settings = b.settings || !cur ? await this.tools?.parseBinding(b.providerId, agentId, b.settings) : cur;
    return { ...keepPolicies(b, prev), ...(settings ? { settings } : {}) };
  }

  /** アイコンだけを変える。null で外す */
  async setAvatar(id: string, avatar: AgentProfile["avatar"] | null): Promise<AgentProfile> {
    const { avatar: _old, ...rest } = await this.getAgent(id);
    return this.stores.agents.upsert({ ...rest, ...(avatar ? { avatar } : {}) });
  }

  /** 使うスキルだけを変える。今はない名前も保存できる（一時的に消えただけのことがある） */
  async setSkills(id: string, skills: string[]): Promise<AgentProfile> {
    return this.stores.agents.upsert({ ...(await this.getAgent(id)), skills: [...new Set(skills)] });
  }

  async getChatAgent(): Promise<AgentProfile | undefined> {
    return (await this.stores.agents.list()).find((a) => a.kind === "chat");
  }

  // ── groups ─────────────────────────────────────────────

  async listGroups(): Promise<BotGroup[]> {
    return (await this.stores.groups.list()).sort((a, b) => a.order - b.order || a.createdAt.localeCompare(b.createdAt));
  }

  async getGroup(id: string): Promise<BotGroup> {
    const g = await this.stores.groups.get(id);
    if (!g) throw notFound("group", id);
    return g;
  }

  async createGroup(name: string): Promise<BotGroup> {
    const order = Math.max(0, ...(await this.listGroups()).map((g) => g.order)) + 1;
    return this.stores.groups.upsert({ id: randomIds.next("grp"), name, order, createdAt: new Date().toISOString() });
  }

  async updateGroup(id: string, patch: { name?: string; order?: number; leadBotId?: string | null }): Promise<BotGroup> {
    const { leadBotId: prevLead, ...group } = await this.getGroup(id);
    const { leadBotId: wanted, ...rest } = patch;
    if (wanted) {
      if (id === MAIN_GROUP_ID) throw invalid("メイングループのメインの Bot は、設定の mainBotId で指定してください");
      const bot = await this.stores.agents.get(wanted);
      if (bot?.kind !== "bot") throw notFound("bot", wanted);
      if (bot.groupId !== id) throw invalid("メインにできるのは、そのグループの Bot だけです");
    }
    const leadBotId = wanted === undefined ? prevLead : wanted;
    return this.stores.groups.upsert({ ...group, ...rest, ...(leadBotId ? { leadBotId } : {}) });
  }

  /** Bot が別のグループに移ったとき。その Bot が元のグループのメインなら未指定に戻す */
  private async clearGroupLead(groupId: string, botId: string): Promise<void> {
    if ((await this.stores.groups.get(groupId))?.leadBotId === botId) await this.updateGroup(groupId, { leadBotId: null });
  }

  /** Bot が残っていれば消さない。勝手に移すと、やりとりできる相手が変わってしまうため */
  async deleteGroup(id: string): Promise<void> {
    await this.getGroup(id);
    if (id === MAIN_GROUP_ID) throw conflict("メイングループは削除できません");
    const bots = (await this.stores.agents.list()).filter((a) => a.groupId === id);
    if (bots.length) throw conflict(`グループに Bot が残っています: ${bots.map((b) => b.name).join(", ")}。先に移動するか削除してください`);
    await this.stores.groups.delete(id);
  }

  // ── settings ───────────────────────────────────────────

  async getSettings(): Promise<Settings> {
    const chat = await this.getChatAgent();
    const raw = await this.stores.settings.get();
    const voice = normalizeVoiceSettings(raw.voice);
    return {
      timezone: defaultTimezone(),
      ...raw,
      ...(voice ? { voice } : {}),
      ...(chat ? { defaultAgentId: chat.id } : {}),
    };
  }

  async updateSettings(
    patch: Pick<Settings, "defaultAgentId" | "timezone"> & {
      mainBotId?: string | null;
      approvalJudge?: Settings["approvalJudge"] | null;
      voice?: Settings["voice"] | null;
    },
  ): Promise<Settings> {
    if (patch.defaultAgentId && patch.defaultAgentId !== (await this.getChatAgent())?.id) {
      throw invalid("チャット用エージェントは 1 体で固定です。モデルやプロンプトを変えるには、そのエージェントを編集してください");
    }
    if (patch.mainBotId) {
      const bot = await this.stores.agents.get(patch.mainBotId);
      if (bot?.kind !== "bot") throw notFound("bot", patch.mainBotId);
      if (bot.groupId !== MAIN_GROUP_ID) throw invalid("メインにできるのは、メイングループの Bot だけです");
    }
    if (patch.approvalJudge?.modelId) await this.getModel(patch.approvalJudge.modelId);
    await this.stores.settings.update({
      ...(patch.approvalJudge !== undefined ? { approvalJudge: patch.approvalJudge ?? undefined } : {}),
      ...(patch.timezone ? { timezone: patch.timezone } : {}),
      ...(patch.mainBotId !== undefined ? { mainBotId: patch.mainBotId ?? undefined } : {}),
      ...(patch.voice !== undefined
        ? {
            voice: patch.voice
              ? normalizeVoiceSettings(keepVoiceProviders((await this.stores.settings.get()).voice, patch.voice), { includeDefaultChibi: true })
              : undefined,
            seededVoice: true,
          }
        : {}),
    });
    return this.getSettings();
  }
}
