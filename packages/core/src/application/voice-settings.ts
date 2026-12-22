import type {
  ChibiVoiceProviderConfig,
  SpeechCppVoiceProviderConfig,
  VoiceCapabilities,
  VoiceProviderConfig,
  VoiceSettings,
} from "../domain/types.js";

export const DEFAULT_SPEECH_URL = "http://127.0.0.1:8080";
export const DEFAULT_SPEECH_PROVIDER_ID = "speech-local";
export const DEFAULT_CHIBI_PROVIDER_ID = "chibi";

export function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

export function emptyVoiceCapabilities(): VoiceCapabilities {
  return {
    serverVad: false,
    transcriptMode: false,
    focusVoice: false,
    voiceCaption: false,
    instructions: false,
    speed: false,
    keywords: false,
    irodoriV5Tags: false,
  };
}

export function defaultChibiProvider(): ChibiVoiceProviderConfig {
  return {
    id: DEFAULT_CHIBI_PROVIDER_ID,
    name: "chibi (内蔵)",
    kind: "chibi",
    defaultQuant: "int8",
    autoSeeded: true,
  };
}

export function defaultSpeechCppProvider(baseUrl = DEFAULT_SPEECH_URL, autoSeeded = false): SpeechCppVoiceProviderConfig {
  return {
    id: DEFAULT_SPEECH_PROVIDER_ID,
    name: "speech.cpp",
    kind: "speech.cpp",
    baseUrl: normalizeBaseUrl(baseUrl) || DEFAULT_SPEECH_URL,
    ...(autoSeeded ? { autoSeeded: true } : {}),
  };
}

export function sanitizeVoiceProvider(p: VoiceProviderConfig): VoiceProviderConfig {
  if (p.kind === "speech.cpp") {
    return {
      ...p,
      name: p.name.trim() || p.id,
      baseUrl: normalizeBaseUrl(p.baseUrl) || DEFAULT_SPEECH_URL,
    };
  }
  return {
    ...p,
    name: p.name.trim() || p.id,
    defaultQuant: p.defaultQuant === "int4" ? "int4" : "int8",
    ...(p.yomiModelId?.trim() ? { yomiModelId: p.yomiModelId.trim() } : {}),
  };
}

/**
 * 旧形式（単一 speech.cpp の baseUrl 直下指定）を含む VoiceSettings を、
 * providers 配列 + asr/tts 割り当ての新形式へ一貫して正規化する。
 */
export function normalizeVoiceSettings(
  raw: VoiceSettings | undefined,
  opts?: { includeDefaultChibi?: boolean },
): VoiceSettings | undefined {
  if (!raw) return undefined;

  const hasProviders = Array.isArray(raw.providers) && raw.providers.length > 0;
  const providers: VoiceProviderConfig[] = hasProviders
    ? raw.providers!.map(sanitizeVoiceProvider)
    : [];

  if (!hasProviders) {
    const legacyUrl = raw.baseUrl ? normalizeBaseUrl(raw.baseUrl) : DEFAULT_SPEECH_URL;
    providers.push(defaultSpeechCppProvider(legacyUrl));
  }

  // 一覧を保存した後は足さない（消したものが読むたびに戻ってしまう）
  if (opts?.includeDefaultChibi && !hasProviders && !providers.some((p) => p.kind === "chibi")) {
    providers.push(defaultChibiProvider());
  }

  const firstSpeech = providers.find((p): p is SpeechCppVoiceProviderConfig => p.kind === "speech.cpp");
  const firstAny = providers[0];

  const asrProviderId =
    raw.asr?.providerId && providers.some((p) => p.id === raw.asr.providerId)
      ? raw.asr.providerId
      : firstSpeech?.id ?? firstAny?.id;
  const ttsProviderId =
    raw.tts?.providerId && providers.some((p) => p.id === raw.tts.providerId)
      ? raw.tts.providerId
      : firstSpeech?.id ?? firstAny?.id;

  const speechForLegacy =
    providers.find((p): p is SpeechCppVoiceProviderConfig => p.id === asrProviderId && p.kind === "speech.cpp") ??
    firstSpeech;

  return {
    enabled: Boolean(raw.enabled),
    providers,
    kind: "speech.cpp",
    baseUrl: speechForLegacy?.baseUrl ?? (raw.baseUrl ? normalizeBaseUrl(raw.baseUrl) : DEFAULT_SPEECH_URL),
    asr: {
      ...(raw.asr ?? {}),
      ...(asrProviderId ? { providerId: asrProviderId } : {}),
      vadEnabled: true,
    },
    tts: {
      ...(raw.tts ?? {}),
      voice: raw.tts?.voice?.trim() || "none",
      ...(ttsProviderId ? { providerId: ttsProviderId } : {}),
    },
  };
}

/**
 * providers を知らない古いアプリからの保存（baseUrl だけの旧形式）で、登録済みのプロバイダーと割り当てを消さない。
 * baseUrl は、認識に使っている speech.cpp に反映する
 */
export function keepVoiceProviders(prev: VoiceSettings | undefined, next: VoiceSettings): VoiceSettings {
  if (next.providers?.length || !prev?.providers?.length) return next;
  const speech = prev.providers.filter((p) => p.kind === "speech.cpp");
  const target = speech.find((p) => p.id === prev.asr.providerId) ?? speech[0];
  const assigned = (p: { providerId?: string; modelId?: string }) => ({
    ...(p.providerId ? { providerId: p.providerId } : {}),
    ...(p.modelId ? { modelId: p.modelId } : {}),
  });
  return {
    ...next,
    providers: prev.providers.map((p) => (next.baseUrl && p.kind === "speech.cpp" && p.id === target?.id ? { ...p, baseUrl: next.baseUrl } : p)),
    asr: { ...assigned(prev.asr), ...next.asr },
    tts: { ...assigned(prev.tts), ...next.tts },
  };
}
