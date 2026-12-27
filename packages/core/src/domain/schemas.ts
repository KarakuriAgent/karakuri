// API 入力の検証スキーマ（HTTP 以外の入口からも使えるよう core に置く）
import { z } from "zod";

const id = z.string().min(1).max(200).regex(/^[A-Za-z0-9._:\/-]+$/, "使える文字は英数字と . _ : / - のみ");

export const thinkingLevelSchema = z.enum(["off", "minimal", "low", "medium", "high", "xhigh"]);

export const modelOverrideSchema = z.object({
  modelId: id.optional(),
  thinkingLevel: thinkingLevelSchema.optional(),
});

export const thinkingConfigSchema = z.object({
  control: z.enum(["effort", "toggle", "template"]),
  levels: z.partialRecord(thinkingLevelSchema, z.string().min(1).nullable()).optional(),
});

const modelDefaultsSchema = z
  .object({
    contextWindow: z.number().int().positive(),
    maxTokens: z.number().int().positive(),
    reasoning: z.boolean(),
    thinking: thinkingConfigSchema,
    input: z.array(z.enum(["text", "image"])),
    compat: z.record(z.string(), z.unknown()),
  })
  .partial();

export const providerInputSchema = z.object({
  id,
  kind: z.string().min(1),
  baseUrl: z.url(),
  catalog: z.string().optional(),
  apiKeyEnv: z.string().regex(/^[A-Z_][A-Z0-9_]*$/).optional(),
  headers: z.record(z.string(), z.string()).optional(),
  modelDefaults: modelDefaultsSchema.optional(),
  toolsBy: z.string().min(1).max(100).optional(),
});
export type ProviderInput = z.infer<typeof providerInputSchema>;

export const providerFromCatalogSchema = z.object({
  catalog: z.string().min(1),
  id: id.optional(),
  apiKeyEnv: z.string().regex(/^[A-Z_][A-Z0-9_]*$/).optional(),
});

export const providerSecretSchema = z.object({ apiKey: z.string().min(1) });

export const discoverSchema = z.object({
  /** 登録するモデル ID（プロバイダー側の ID）。省略時は候補を返すだけ */
  register: z.union([z.literal("all"), z.array(z.string().min(1))]).optional(),
});

export const modelInputSchema = z.object({
  id: id.optional(),
  providerId: id,
  modelId: z.string().min(1),
  name: z.string().optional(),
  contextWindow: z.number().int().positive(),
  maxTokens: z.number().int().positive(),
  reasoning: z.boolean().default(false),
  // 省略時は今の値を保ち、null で消す
  thinking: thinkingConfigSchema.nullable().optional(),
  input: z.array(z.enum(["text", "image"])).default(["text"]),
  compat: z.record(z.string(), z.unknown()).optional(),
  cost: z
    .object({ input: z.number(), output: z.number(), cacheRead: z.number(), cacheWrite: z.number() })
    .optional(),
});
export type ModelInput = z.infer<typeof modelInputSchema>;

/** エージェントの一覧に毎回含まれるので、小さい画像だけにする */
export const MAX_AVATAR_BYTES = 512 * 1024;
export const avatarColorSchema = z.string().regex(/^#[0-9a-f]{6}$/i, "color は #rrggbb で指定してください");
export const avatarSchema = z.object({
  image: z
    .string()
    .max(Math.ceil(MAX_AVATAR_BYTES / 3) * 4 + 30, "画像は 512KB までです")
    .regex(/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/, "image は JPEG・PNG・WebP の data URL で指定してください"),
  color: avatarColorSchema.optional(),
});

const toolActionSchema = z.enum(["allow", "auto", "ask", "deny"]);
export const toolPolicySchema = z.object({
  action: toolActionSchema,
  rules: z
    .array(
      z.object({
        when: z
          .array(z.object({ arg: z.string().trim().min(1).max(200), op: z.enum(["is", "like"]), values: z.array(z.string().min(1).max(500)).min(1).max(100) }))
          .min(1)
          .max(10),
        action: toolActionSchema,
      }),
    )
    .max(50)
    .default([]),
});
const toolPoliciesSchema = z.record(z.string().min(1), toolPolicySchema);

const skillNames = z.array(z.string().min(1).max(255)).max(500);
export const agentSkillsSchema = z.object({ skills: skillNames });

/** 形の詳しい検査は SkillStore が行う */
export const skillCreateSchema = z.object({ name: z.string().min(1), content: z.string() });
export const skillUpdateSchema = z.object({ content: z.string(), revision: z.string().optional() });

const voiceModelIdSchema = z.string().trim().min(1).max(200);
export const voiceCustomModelIdSchema = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/, "モデル ID は小文字英数字と . _ - のみ使えます");

export const speechCppVoiceProviderSchema = z.object({
  id,
  name: z.string().trim().min(1).max(100),
  kind: z.literal("speech.cpp"),
  baseUrl: z.url({ protocol: /^https?$/ }),
  autoSeeded: z.boolean().optional(),
});

export const chibiVoiceProviderSchema = z.object({
  id,
  name: z.string().trim().min(1).max(100),
  kind: z.literal("chibi"),
  defaultQuant: z.enum(["int8", "int4"]).optional(),
  yomiModelId: voiceModelIdSchema.optional(),
  autoSeeded: z.boolean().optional(),
});

export const voiceProviderConfigSchema = z.discriminatedUnion("kind", [
  speechCppVoiceProviderSchema,
  chibiVoiceProviderSchema,
]);

export const voiceProviderUpdateSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  baseUrl: z.url({ protocol: /^https?$/ }).optional(),
  defaultQuant: z.enum(["int8", "int4"]).optional(),
  yomiModelId: voiceModelIdSchema.nullable().optional(),
});

export const voiceProviderProbeSchema = z.discriminatedUnion("kind", [
  z.object({
    id: id.optional(),
    name: z.string().trim().min(1).max(100).optional(),
    kind: z.literal("speech.cpp"),
    baseUrl: z.url({ protocol: /^https?$/ }),
  }),
  z.object({
    id: id.optional(),
    name: z.string().trim().min(1).max(100).optional(),
    kind: z.literal("chibi"),
    defaultQuant: z.enum(["int8", "int4"]).optional(),
    yomiModelId: voiceModelIdSchema.optional(),
  }),
]);

export const voiceModelImportUrlSchema = z.object({
  url: z.url({ protocol: /^https?$/ }),
  id: voiceCustomModelIdSchema.optional(),
  name: z.string().trim().min(1).max(120),
  task: z.enum(["tts", "yomi", "asr"]).default("tts"),
  voices: z.array(z.string().trim().min(1).max(100)).max(100).optional(),
  yomiModelId: voiceModelIdSchema.optional(),
});

export const voiceModelUpdateSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  voices: z.array(z.string().trim().min(1).max(100)).max(100).optional(),
  yomiModelId: voiceModelIdSchema.nullable().optional(),
});

export const agentVoiceSchema = z.object({
  providerId: id.optional(),
  modelId: voiceModelIdSchema.optional(),
  voice: z.string().trim().min(1).max(200).optional(),
  voiceCaption: z.string().trim().max(500).optional(),
  instructions: z.string().trim().max(500).optional(),
  speed: z.number().min(0.25).max(4).optional(),
});

export const voiceAsrConfigSchema = z.object({
  providerId: id.optional(),
  modelId: voiceModelIdSchema.optional(),
  vadEnabled: z.boolean().optional(),
  silenceDurationMs: z.number().int().min(200).max(5000).optional(),
  threshold: z.number().min(0.05).max(0.95).optional(),
  transcriptMode: z.enum(["verbatim", "intended"]).optional(),
  focusVoice: z.string().trim().max(200).optional(),
  autoBotKeywords: z.boolean().optional(),
  customKeywords: z.array(z.string().trim().min(1).max(200)).max(200).optional(),
});

export const voiceTtsConfigSchema = z.object({
  providerId: id.optional(),
  modelId: voiceModelIdSchema.optional(),
  voice: z.string().trim().min(1).max(200).default("none"),
  voiceCaption: z.string().trim().max(500).optional(),
  instructions: z.string().trim().max(500).optional(),
  speed: z.number().min(0.25).max(4).optional(),
});

export const voiceSettingsSchema = z.object({
  enabled: z.boolean(),
  providers: z.array(voiceProviderConfigSchema).max(32).optional(),
  kind: z.literal("speech.cpp").optional(),
  baseUrl: z.url({ protocol: /^https?$/ }).optional(),
  asr: voiceAsrConfigSchema.default({}),
  tts: voiceTtsConfigSchema.default({ voice: "none" }),
});

/** 省略は今のまま、null は設定を外す。既定値を入れると、省略した項目まで書き換わるので入れない */
const clearable = <T extends z.ZodRawShape>(shape: T) =>
  z.object(Object.fromEntries(Object.entries(shape).map(([k, v]) => [k, (v as z.ZodType).nullable().optional()])) as unknown as {
    [K in keyof T]: z.ZodOptional<z.ZodNullable<T[K]>>;
  });
const voiceAsrPatchSchema = clearable(voiceAsrConfigSchema.shape);
const voiceTtsPatchSchema = clearable({ ...voiceTtsConfigSchema.shape, voice: voiceTtsConfigSchema.shape.voice.unwrap() });

export const voiceConfigPatchSchema = z.object({
  enabled: z.boolean().optional(),
  asr: voiceAsrPatchSchema.optional(),
  tts: voiceTtsPatchSchema.optional(),
});

export const apiTokenCreateSchema = z.object({
  label: z.string().trim().min(1).max(100),
});

export const voiceTestSchema = z.object({
  baseUrl: z.url({ protocol: /^https?$/ }).optional(),
  providerId: id.optional(),
  modelId: voiceModelIdSchema.optional(),
  tts: agentVoiceSchema.optional(),
  text: z.string().trim().min(1).max(500).optional(),
});

export const voiceTtsSchema = z.object({
  text: z.string().trim().min(1).max(4000),
  agentId: id.optional(),
  providerId: id.optional(),
  modelId: voiceModelIdSchema.optional(),
  baseUrl: z.url({ protocol: /^https?$/ }).optional(),
  tts: agentVoiceSchema.optional(),
  responseFormat: z.enum(["wav", "pcm"]).default("wav"),
});

export const voiceClientEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("session.start"),
    target: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("bot"), botId: id }),
      z.object({ kind: z.literal("chat"), sessionId: id.optional() }),
    ]),
    inputSampleRate: z.union([z.literal(16000), z.literal(24000)]),
    preferredOutputSampleRate: z.union([z.literal(24000), z.literal(48000)]).optional(),
    override: modelOverrideSchema.optional(),
    handsFree: z.boolean().optional(),
    silenceTimeoutSeconds: z.number().int().min(5).max(3600).optional(),
  }),
  z.object({ type: z.literal("tts.played"), segmentId: z.number().int().min(0) }),
  z.object({ type: z.literal("tts.playback_finished"), segmentId: z.number().int().min(0) }),
  z.object({ type: z.literal("input.mute"), muted: z.boolean() }),
  z.object({ type: z.literal("input.interrupt") }),
  z.object({ type: z.literal("approval.decide"), approvalId: id, decision: z.enum(["approve", "deny"]) }),
  z.object({ type: z.literal("session.stop") }),
]);

export const agentInputSchema = z.object({
  id,
  name: z.string().min(1),
  // 省略時は今の値を保つ
  description: z.string().max(1000).optional(),
  /** null で外す。画像は縮小済みの data URL */
  avatar: avatarSchema.nullable().optional(),
  messaging: z.boolean().optional(),
  notify: z.boolean().optional(),
  /** 省略時は今の値を保ち、null で共通設定に戻す */
  voice: agentVoiceSchema.nullable().optional(),
  groupId: id.optional(),
  modelId: id,
  thinkingLevel: thinkingLevelSchema.default("off"),
  systemPrompt: z.string().default(""),
  params: z
    .object({ temperature: z.number().min(0).max(2).optional(), maxTokens: z.number().int().positive().optional() })
    .optional(),
  /** 1 回の実行での応答回数の上限。0 は制限なし。省略時は今の値を保ち、null で既定に戻す */
  maxTurns: z.number().int().min(0).max(100_000).nullable().optional(),
  tools: z
    .array(z.object({ providerId: z.string().min(1), include: z.array(z.string().min(1)), /** 省略時は今の値を保つ */ policies: toolPoliciesSchema.optional(), /** 省略時は今の値を保つ */ settings: z.record(z.string(), z.unknown()).optional() }))
    .refine((bs) => new Set(bs.map((b) => b.providerId)).size === bs.length, "同じ提供元が重複しています")
    // 省略時は今の値を保つ
    .optional(),
  /** 省略時は今の値を保ち、null で消す。modelId は、省略が共通に合わせる、null がこのエージェントと同じモデル */
  approvalJudge: z.object({ modelId: id.nullable().optional(), guide: z.string().trim().max(4000).optional() }).nullable().optional(),
  /** 省略時は今の値を保つ */
  skills: skillNames.optional(),
});
export type AgentInput = z.infer<typeof agentInputSchema>;

const base64url = z.string().regex(/^[A-Za-z0-9_-]+={0,2}$/).max(200);
const webPushTargetSchema = z.object({
  kind: z.literal("web"),
  endpoint: z.url({ protocol: /^https$/ }).max(2000),
  keys: z.object({ p256dh: base64url, auth: base64url }),
});
const customPushTargetSchema = z
  .object({
    kind: z.string().regex(/^[a-z0-9][a-z0-9-]{0,23}(:[a-z0-9][a-z0-9-]{0,23})?$/, "通知先の種類が不正です"),
  })
  .catchall(z.unknown())
  .refine((t) => t.kind !== "web", "web の通知先は標準の形式で指定してください");
export const pushDeviceInputSchema = z.object({
  target: z.union([webPushTargetSchema, customPushTargetSchema]),
  label: z.string().trim().min(1).max(100),
});
export type PushDeviceInput = z.infer<typeof pushDeviceInputSchema>;
/** 画面で見た実行・承認・質問の ID */
export const notificationsSeenSchema = z.object({ ids: z.array(z.string().min(1).max(100)).min(1).max(100) });

export const toolProviderInputSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,23}$/, "ID は英小文字・数字・- の 24 文字までで指定してください"),
  kind: z.string().min(1),
  name: z.string().trim().min(1).max(50),
  enabled: z.boolean().optional(),
  config: z.record(z.string(), z.unknown()).optional(),
});
export type ToolProviderInput = z.infer<typeof toolProviderInputSchema>;
/** 省略した項目は今の値を保つ */
export const toolProviderUpdateSchema = toolProviderInputSchema.omit({ id: true, kind: true })
  .extend({
    policies: toolPoliciesSchema,
    /** null ですべてに戻す */
    expose: z.array(z.string().min(1).max(200)).max(1000).nullable(),
    sampling: z.enum(["ask", "allow", "deny"]),
  })
  .partial();
export type ToolProviderUpdate = z.infer<typeof toolProviderUpdateSchema>;
export const approvalDecisionSchema = z.union([
  z.object({ decision: z.enum(["approve", "deny"]), note: z.string().max(1000).optional(), /** ToolApproval.remember の番号。登録しないなら省略 */ remember: z.number().int().min(0).optional() }),
  z.object({ decision: z.literal("question"), text: z.string().trim().min(1).max(20_000) }),
]);
export const subscriptionInputSchema = z.object({
  providerId: z.string().min(1),
  uri: z.string().trim().min(1).max(1000).regex(/^[\x21-\x7e]+$/, "URI に空白や日本語は使えません"),
  instruction: z.string().trim().min(1).max(4000),
  enabled: z.boolean().optional(),
});
export type SubscriptionInput = z.infer<typeof subscriptionInputSchema>;
export const subscriptionUpdateSchema = subscriptionInputSchema.omit({ providerId: true }).partial();
export type SubscriptionUpdate = z.infer<typeof subscriptionUpdateSchema>;
const scheduleTimezone = z.string().trim().min(1).max(100);
const cronExpr = z.string().trim().min(1).max(200);
export const scheduleInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  when: z.discriminatedUnion("type", [z.object({ type: z.literal("once"), at: z.string().trim().min(1).max(50) }), z.object({ type: z.literal("cron"), expr: cronExpr, timezone: scheduleTimezone.optional() })]),
  instruction: z.string().trim().min(1).max(4000),
  /** null でなくす */
  script: z.object({ command: z.string().trim().min(1).max(4000), cwd: z.string().trim().min(1).max(1000).optional(), timeoutSeconds: z.number().int().min(1).max(600).optional() }).nullable().optional(),
  enabled: z.boolean().optional(),
  canAddOnce: z.boolean().optional(),
});
export type ScheduleInput = z.infer<typeof scheduleInputSchema>;
export const scheduleUpdateSchema = scheduleInputSchema.partial();
export type ScheduleUpdate = z.infer<typeof scheduleUpdateSchema>;
export const scheduleConfirmSchema = z.object({ instruction: z.string().min(1).max(4000) });
export const schedulePreviewSchema = z.object({ cron: cronExpr, timezone: scheduleTimezone.optional() });
export const questionAnswerSchema = z.object({ action: z.enum(["accept", "decline"]), values: z.record(z.string(), z.unknown()).optional() });
const promptArgsSchema = z.record(z.string(), z.string().max(20_000)).default({});
export const toolPromptSchema = z.object({ name: z.string().min(1), args: promptArgsSchema });
export const toolPromptCompleteSchema = toolPromptSchema.extend({ arg: z.string().min(1), value: z.string().max(20_000) });
/** digest は、ユーザーに見せた中身のもの */
export const skillImportSchema = z.object({ uri: z.string().min(1).max(2_000), name: z.string().min(1), digest: z.string().min(1), replace: z.boolean().optional() });
export const appToolCallSchema = z.object({ name: z.string().min(1).max(500), args: z.record(z.string(), z.unknown()).default({}), confirmed: z.boolean().optional() });
export const toolSecretSchema = z.object({ value: z.string().min(1) });

const groupName = z.string().trim().min(1).max(50);
export const groupCreateSchema = z.object({ name: groupName });
export const groupUpdateSchema = z.object({
  name: groupName.optional(),
  order: z.number().int().optional(),
  /** null で未指定に戻す */
  leadBotId: id.nullable().optional(),
});

/** to の null はグループの全員 */
export const shareUpdateSchema = z.strictObject({ to: z.array(id).min(1).max(100).nullable().optional(), access: z.enum(["read", "write"]).optional() });

export const settingsInputSchema = z.object({
  /** null で未指定に戻す */
  mainBotId: id.nullable().optional(),
  defaultAgentId: id.optional(),
  /** null で既定（Bot と同じモデル、目安なし）に戻す */
  approvalJudge: z.object({ modelId: id.optional(), guide: z.string().trim().max(4000).optional() }).nullable().optional(),
  /** 音声対話の全体設定。null で無効化・削除 */
  voice: voiceSettingsSchema.nullable().optional(),
  timezone: z
    .string()
    .refine((tz) => {
      try {
        new Intl.DateTimeFormat("en", { timeZone: tz });
        return true;
      } catch {
        return false;
      }
    }, "タイムゾーンは Asia/Tokyo のような名前で指定してください")
    .optional(),
});

export const sessionCreateSchema = z.object({
  agentId: id.optional(),
  title: z.string().max(200).optional(),
  override: modelOverrideSchema.optional(),
});

export const sessionUpdateSchema = z.object({
  agentId: id.optional(),
  title: z.string().max(200).optional(),
  /** null でエージェントの既定に戻す */
  override: modelOverrideSchema.nullable().optional(),
  nsfw: z.boolean().optional(),
});

const memoryText = z.string().trim().min(1).max(120);
export const memoryCreateSchema = z.object({ text: memoryText, due: z.string().optional() });
export const memoryUpdateSchema = z.object({ text: memoryText.optional(), due: z.string().nullable().optional() });
export const memoryQuerySchema = z.object({ status: z.enum(["active", "archived"]).optional() });

export const messagePageSchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: z.string().min(1).optional(),
  /** このメッセージから最新までを返す（検索の結果から飛ぶとき）。before とは一緒に使えない */
  through: z.string().min(1).optional(),
});

export const searchQuerySchema = z.object({
  q: z.string().max(200),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  /** NSFW の印が付いたチャットも探すか */
  nsfw: z.enum(["0", "1"]).default("0").transform((v) => v === "1"),
});

export const draftSchema = z.object({ text: z.string().max(4000) });

export const userInputSchema = z.object({
  text: z.string().min(1),
  images: z.array(z.object({ mimeType: z.string().regex(/^image\//), data: z.string().min(1) })).optional(),
});

export const botMessageInputSchema = userInputSchema.extend({
  override: modelOverrideSchema.optional(),
});
