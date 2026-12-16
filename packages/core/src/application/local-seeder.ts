import type { ProviderConfig } from "../domain/types.js";
import type { Logger, Stores } from "../ports/index.js";
import type { ConfigService } from "./config-service.js";

export interface LocalProviderCandidate {
  id: string;
  kind: string;
  baseUrl: string;
  /** 疎通確認用の URL（未指定なら `${baseUrl}/models`） */
  probeUrl?: string;
  apiKeyEnv?: string;
  modelDefaults?: ProviderConfig["modelDefaults"];
}

/** 埋め込み・リランク用と思われるモデル（チャットに使えないので自動登録しない） */
export const looksLikeEmbeddingModel = (id: string) => /(embed|rerank|^bge|[-_/]bge|^e5-|[-_/]e5-|minilm|gte-)/i.test(id);

/**
 * 起動時にローカルの LLM サーバーを探して自動登録する。
 * - 一度登録したもの（seededProviders に記録）は、削除されても再登録しない
 * - モデルは毎回 discover して新しいものを追加する（既存の設定は上書きしない）
 * - チャット用エージェントがなければ作る
 */
export class LocalProviderSeeder {
  constructor(
    private readonly stores: Stores,
    private readonly config: ConfigService,
    private readonly logger: Logger,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async run(candidates: LocalProviderCandidate[]): Promise<void> {
    for (const c of candidates) {
      try {
        await this.seedOne(c);
      } catch (e) {
        this.logger.warn(`local provider '${c.id}' の自動登録に失敗`, { error: (e as Error).message });
      }
    }
    await this.ensureDefaultAgent(candidates.map((c) => c.id));
  }

  private async seedOne(c: LocalProviderCandidate): Promise<void> {
    const settings = await this.stores.settings.get();
    const seeded = new Set(settings.seededProviders ?? []);
    const existing = await this.stores.providers.get(c.id);

    if (!existing) {
      if (seeded.has(c.id)) return; // ユーザーが削除したものは戻さない
      if (!(await this.reachable(c))) {
        this.logger.debug(`local provider '${c.id}' は応答なし（${c.baseUrl}）`);
        return;
      }
      await this.config.putProvider(
        { id: c.id, kind: c.kind, baseUrl: c.baseUrl, apiKeyEnv: c.apiKeyEnv, modelDefaults: c.modelDefaults },
        { autoSeeded: true },
      );
      seeded.add(c.id);
      await this.stores.settings.update({ seededProviders: [...seeded] });
      this.logger.info(`local provider '${c.id}' を自動登録しました`, { baseUrl: c.baseUrl });
    } else if (!existing.autoSeeded) {
      return; // 手動で作ったものには触らない
    }

    try {
      const { models: candidates } = await this.config.discoverModels(c.id);
      const fresh = candidates.filter((m) => !m.registered && !looksLikeEmbeddingModel(m.modelId)).map((m) => m.modelId);
      if (fresh.length) {
        await this.config.discoverModels(c.id, fresh);
        this.logger.info(`local provider '${c.id}' のモデルを登録しました`, { models: fresh });
      }
    } catch (e) {
      this.logger.warn(
        `local provider '${c.id}' のモデル取得に失敗。API キーが必要なら PUT /v1/providers/${c.id}/secret の後に POST /v1/providers/${c.id}/discover を実行してください`,
        { error: (e as Error).message },
      );
    }
  }

  private async reachable(c: LocalProviderCandidate): Promise<boolean> {
    try {
      const res = await this.fetchFn(c.probeUrl ?? `${c.baseUrl.replace(/\/$/, "")}/models`, {
        signal: AbortSignal.timeout(1500),
      });
      // 401/403 でもサーバーは居る
      return res.status < 500;
    } catch {
      return false;
    }
  }

  /** 候補の並び順（＝優先順）で最初に見つかったモデルを使う */
  private async ensureDefaultAgent(providerOrder: string[]): Promise<void> {
    if (await this.config.getChatAgent()) return;
    const models = (await this.stores.models.list()).filter((m) => !looksLikeEmbeddingModel(m.modelId));
    const rank = (pid: string) => (providerOrder.includes(pid) ? providerOrder.indexOf(pid) : providerOrder.length);
    const model = models.sort((a, b) => rank(a.providerId) - rank(b.providerId))[0];
    if (!model) return;
    // 同じ ID の Bot がいれば上書きしない
    const id = (await this.stores.agents.get("default")) ? "chat" : "default";
    if (await this.stores.agents.get(id)) return;
    await this.config.putAgent({
      id,
      name: "Default",
      modelId: model.id,
      thinkingLevel: "off",
      systemPrompt: "You are a helpful assistant.",
      tools: [],
      skills: [],
    });
    this.logger.info(`チャット用エージェントを作成しました`, { id, modelId: model.id });
  }
}
