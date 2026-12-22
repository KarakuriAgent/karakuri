import type { VoiceModelDescriptor, VoiceModelTask, VoiceProviderStatus, VoiceStatus } from "./api";

/** 指定タスクのモデル一覧をプロバイダー別に絞り込む */
export function modelsForTask(
  models: VoiceModelDescriptor[] | undefined,
  task: VoiceModelTask,
  providerId?: string,
): VoiceModelDescriptor[] {
  if (!models?.length) return [];
  return models.filter((m) => m.task === task && (!providerId || m.providerId === providerId));
}

/** 指定タスクのモデルを持つプロバイダー一覧を返す */
export function providersForTask(
  providers: VoiceProviderStatus[] | undefined,
  task: VoiceModelTask,
): VoiceProviderStatus[] {
  if (!providers?.length) return [];
  return providers.filter((p) => {
    // chibi はリアルタイムの認識に対応していない（認識モデルは保存できるだけ）
    if (task === "asr" && p.provider.kind === "chibi") return false;
    if (p.models.some((m) => m.task === task)) return true;
    // speech.cpp は未接続中でも選択候補として残す（設定編集用）
    if (p.provider.kind === "speech.cpp") return true;
    if (p.provider.kind === "chibi" && (task === "tts" || task === "yomi")) return true;
    return false;
  });
}

/** 選択中 TTS モデルに応じた話者候補・オプション判定を返す */
export function resolveTtsSelectionMeta(
  status: VoiceStatus | undefined,
  providerId?: string,
  modelId?: string,
  currentVoice?: string,
): {
  model?: VoiceModelDescriptor;
  voices: string[];
  supportsSpeed: boolean;
  supportsVoiceCaption: boolean;
  supportsInstructions: boolean;
} {
  const models = modelsForTask(status?.availableModels, "tts", providerId);
  const model = (modelId ? models.find((m) => m.modelId === modelId || m.id === modelId) : undefined) ?? models[0];
  const opts = new Set(model?.options ?? []);
  const rawVoices = model?.voices ?? status?.voices ?? [];
  const voices = [...new Set([...rawVoices, ...(currentVoice ? [currentVoice] : []), ...(rawVoices.length === 0 ? ["none"] : [])])];
  const hasExplicitOpts = model?.options !== undefined;
  return {
    model,
    voices,
    supportsSpeed: hasExplicitOpts ? opts.has("speed") : status?.capabilities.speed !== false,
    supportsVoiceCaption: hasExplicitOpts ? opts.has("voice_caption") : Boolean(status?.capabilities.voiceCaption),
    supportsInstructions: hasExplicitOpts ? opts.has("instructions") : Boolean(status?.capabilities.instructions),
  };
}

/** 選択中 ASR モデルに応じたオプション・VAD 情報を返す */
export function resolveAsrSelectionMeta(
  status: VoiceStatus | undefined,
  providerId?: string,
  modelId?: string,
): {
  model?: VoiceModelDescriptor;
  vadModel?: VoiceModelDescriptor;
  supportsTranscriptMode: boolean;
  supportsFocusVoice: boolean;
  supportsKeywords: boolean;
} {
  const models = modelsForTask(status?.availableModels, "asr", providerId);
  const model = (modelId ? models.find((m) => m.modelId === modelId || m.id === modelId) : undefined) ?? models[0];
  const vadModel = modelsForTask(status?.availableModels, "vad", providerId)[0];
  const opts = new Set(model?.options ?? []);
  const hasExplicitOpts = model?.options !== undefined;
  return {
    model,
    vadModel,
    supportsTranscriptMode: hasExplicitOpts ? opts.has("transcript_mode") : Boolean(status?.capabilities.transcriptMode),
    supportsFocusVoice: hasExplicitOpts ? opts.has("voice") : Boolean(status?.capabilities.focusVoice),
    supportsKeywords: hasExplicitOpts ? opts.has("keywords") : status?.capabilities.keywords !== false,
  };
}

export function formatVoiceBytes(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes)) return "";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}
