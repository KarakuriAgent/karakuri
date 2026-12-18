import { closestThinkingLevel, normalizeModelOverride, type AgentProfile, type ModelConfig, type ModelOverride, type ThinkingLevel } from "@karakuri/core/types";

export interface EffectiveModelSettings {
  defaultModel: ModelConfig | undefined;
  /** セッション等に保存されていた modelId が削除済みならその ID */
  missingModelId: string | undefined;
  model: ModelConfig | undefined;
  thinkingLevel: ThinkingLevel;
  isOverridden: boolean;
  narrowerContext: boolean;
}

/** エージェントの既定設定に ModelOverride を重ねた実効設定を求める */
export function resolveEffectiveModel(
  agent: AgentProfile | undefined,
  models: ModelConfig[],
  rawOverride: ModelOverride | undefined,
): EffectiveModelSettings {
  const override = normalizeModelOverride(rawOverride);
  const defaultModel = models.find((m) => m.id === agent?.modelId);
  const defaultThinking = closestThinkingLevel(defaultModel, agent?.thinkingLevel ?? "off");

  const overrideModel = override?.modelId ? models.find((m) => m.id === override.modelId) : undefined;
  const missingModelId = override?.modelId && !overrideModel ? override.modelId : undefined;

  const model = missingModelId ? defaultModel : (overrideModel ?? defaultModel);
  const baseThinking = missingModelId ? (agent?.thinkingLevel ?? "off") : (override?.thinkingLevel ?? agent?.thinkingLevel ?? "off");
  const thinkingLevel = closestThinkingLevel(model, baseThinking);

  const isOverridden = Boolean(
    override &&
      !missingModelId &&
      (model?.id !== defaultModel?.id || thinkingLevel !== defaultThinking),
  );
  const narrowerContext = Boolean(model && defaultModel && model.id !== defaultModel.id && model.contextWindow < defaultModel.contextWindow);

  return { defaultModel, missingModelId, model, thinkingLevel, isOverridden, narrowerContext };
}

/** 選択されたモデル・思考レベルから、エージェント既定値との差分だけの ModelOverride を作る */
export function buildModelOverride(
  agent: AgentProfile,
  models: ModelConfig[],
  next: { modelId: string; thinkingLevel: ThinkingLevel },
): ModelOverride | undefined {
  const nextModel = models.find((m) => m.id === next.modelId);
  const defaultThinkingOnNext = closestThinkingLevel(nextModel, agent.thinkingLevel);
  const nextThinking = closestThinkingLevel(nextModel, next.thinkingLevel);

  const modelDiff = next.modelId !== agent.modelId;
  const thinkingDiff = nextThinking !== defaultThinkingOnNext;
  if (!modelDiff && !thinkingDiff) return undefined;

  return {
    ...(modelDiff ? { modelId: next.modelId } : {}),
    ...(thinkingDiff ? { thinkingLevel: nextThinking } : {}),
  };
}
