import { CLIENT_METADATA_PATH, clientMetadata } from "@karakuri/tools-mcp";
import { PLUGIN_CAPABILITIES } from "@karakuri/plugin-sdk";
import { MAX_ZIP_BYTES, pluginJudgeSchema, type PluginManager } from "@karakuri/plugins";
import { MAX_WORKSPACE_FILE_BYTES, Workspace, type ShareService } from "@karakuri/tools-command";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { bodyLimit } from "hono/body-limit";
import { serveStatic } from "@hono/node-server/serve-static";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { streamSSE } from "hono/streaming";
import { z, ZodError, type ZodType } from "zod";
import {
  agentInputSchema,
  notFound,
  agentSkillsSchema,
  appToolCallSchema,
  type AppViewService,
  approvalDecisionSchema,
  questionAnswerSchema,
  scheduleConfirmSchema,
  scheduleInputSchema,
  schedulePreviewSchema,
  scheduleUpdateSchema,
  subscriptionInputSchema,
  subscriptionUpdateSchema,
  MAX_AVATAR_BYTES,
  avatarColorSchema,
  avatarSchema,
  discoverSchema,
  groupCreateSchema,
  groupUpdateSchema,
  shareUpdateSchema,
  KarakuriError,
  memoryCreateSchema,
  memoryQuerySchema,
  memoryUpdateSchema,
  messagePageSchema,
  searchQuerySchema,
  modelInputSchema,
  providerFromCatalogSchema,
  providerInputSchema,
  toolPolicySchema,
  providerSecretSchema,
  sessionCreateSchema,
  sessionUpdateSchema,
  settingsInputSchema,
  skillCreateSchema,
  skillImportSchema,
  skillUpdateSchema,
  toolProviderInputSchema,
  toolProviderUpdateSchema,
  toolPromptCompleteSchema,
  toolPromptSchema,
  toolSecretSchema,
  userInputSchema,
  apiTokenCreateSchema,
  botMessageInputSchema,
  draftSchema,
  notificationsSeenSchema,
  pushDeviceInputSchema,
  voiceConfigPatchSchema,
  voiceModelImportUrlSchema,
  voiceModelUpdateSchema,
  voiceProviderConfigSchema,
  voiceProviderProbeSchema,
  voiceProviderUpdateSchema,
  voiceTestSchema,
  voiceTtsSchema,
  type VoiceModelTask,
  type VoiceProviderConfig,
  type NotificationService,
  type ApprovalService,
  type QuestionService,
  type ScheduleService,
  type SubscriptionService,
  type BotService,
  type ChatService,
  type ConversationSearch,
  type ConfigService,
  type EventHub,
  type Logger,
  type LoginFailure,
  type MemoryService,
  type RunChannel,
  type RunEvent,
  type ServerEvent,
  type SkillService,
  type ToolService,
  type VoiceSessionService,
} from "@karakuri/core";
import type { MemoryAdmin } from "@karakuri/memory-longterm";
import type { FocusVoiceService } from "./focus-voices.js";
import { MAX_ATTACHED_IMAGE_BYTES, UPLOAD_CHUNK_BYTES, type UploadOwner, type UploadStore } from "./uploads.js";
import type { AuthVariables, OidcAuth } from "./auth/oidc.js";
import { hostPage, PLUGIN_UI_COOKIE, PluginUiAccess } from "./auth/plugin-ui.js";

const INLINE_IMAGES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

export interface AppDeps {
  config: ConfigService;
  chat: ChatService;
  bots: BotService;
  memory: MemoryService;
  /** 会話の検索（左メニュー） */
  search?: ConversationSearch;
  /** 長期記憶の確認と修正（設定の「長期記憶」） */
  longTerm?: { admin: MemoryAdmin };
  tools: ToolService;
  /** Bot どうしのファイルの共有 */
  shares?: ShareService;
  skills: SkillService;
  apps: AppViewService;
  approvals: ApprovalService;
  questions: QuestionService;
  subscriptions: SubscriptionService;
  schedules: ScheduleService;
  notifications: NotificationService;
  plugins?: PluginManager;
  voice?: VoiceSessionService;
  /** Focus mode で追う声の登録 */
  focusVoices?: FocusVoiceService;
  /** 画面から送られたファイルの受け取り口（docs/uploads.md） */
  uploads?: UploadStore;
  hub: EventHub;
  logger: Logger;
  auth: OidcAuth;
  /** ビルド済み Web クライアント（存在すれば配信する） */
  webDir?: string;
  version: string;
  /** アプリ（WebView）でプラグインの画面を開くための入場券。省略時はここで作る */
  pluginUi?: PluginUiAccess;
}

const OAUTH_CALLBACK = "/oauth/callback";

/** 先に /v1/uploads で送った画像を、ID で付ける */
const attachmentsSchema = z.array(z.string().max(64)).max(10).optional();
const sendSchema = userInputSchema.extend({ attachments: attachmentsSchema });
const botSendSchema = botMessageInputSchema.extend({ attachments: attachmentsSchema });

const workspacePath = z.string().max(4096);
const workspaceFolderSchema = z.strictObject({ path: workspacePath.min(1) });
const workspaceMoveSchema = z.strictObject({ from: workspacePath.min(1), to: workspacePath.min(1) });

/** 1 つのスキルの上限（20 MB）に、multipart の区切りの分を足したもの */
const MAX_SKILL_REQUEST_BYTES = 22 * 1024 * 1024;
const MAX_PLUGIN_UPLOAD_BYTES = MAX_ZIP_BYTES + 2 * 1024 * 1024;
/** 60 秒・96 kHz・16 bit のモノラル WAV が入る大きさ */
const MAX_FOCUS_VOICE_REQUEST_BYTES = 12 * 1024 * 1024;
const MAX_VOICE_MODEL_UPLOAD_BYTES = 102 * 1024 * 1024;

const longTermFactsQuerySchema = z.object({ state: z.enum(["current", "past"]).optional() });
const longTermFactUpdateSchema = z.object({ text: z.string().trim().min(1).max(150) });

const pluginGitInstallSchema = z.object({
  gitUrl: z.string().trim().min(1).max(500),
  ref: z.string().trim().max(200).optional(),
  path: z.string().trim().max(200).optional(),
  replace: z.boolean().optional(),
});

const pluginConfigUpdateSchema = z.object({
  enabled: z.boolean().optional(),
  denyCapabilities: z.array(z.enum(PLUGIN_CAPABILITIES)).optional(),
  allowedBots: z.array(z.string().trim().min(1).max(200)).optional(),
  toolPolicies: z.record(z.string(), toolPolicySchema).optional(),
  toolJudge: pluginJudgeSchema.optional(),
});

const pluginSettingsUpdateSchema = z.object({
  values: z.record(z.string(), z.unknown()).optional(),
  secrets: z.record(z.string(), z.string().nullable()).optional(),
});

const STATUS: Record<KarakuriError["code"], 400 | 401 | 404 | 409 | 502> = {
  invalid: 400,
  unauthorized: 401,
  not_found: 404,
  conflict: 409,
  busy: 409,
  upstream: 502,
};

async function body<T>(c: Context, schema: ZodType<T>): Promise<T> {
  let raw: unknown = {};
  const text = await c.req.text();
  if (text.trim()) {
    try {
      raw = JSON.parse(text);
    } catch {
      throw new KarakuriError("invalid", "JSON として解釈できません");
    }
  }
  return schema.parse(raw);
}

/** アプリから始めた道具のログインの戻り先。Web の画面ではなくアプリに結果を返す（決まった 1 つだけ） */
export const APP_TOOL_LOGIN_RETURN = "app.karakuri.mobile:/tools-login";
const toolLoginSchema = z.object({ returnTo: z.enum(["web", "app"]).optional() });

const pluginUiTicketSchema = z.object({ path: z.string().min(1).max(500) });
const pluginPageActionSchema = z.object({ action: z.string().min(1).max(200), values: z.record(z.string(), z.unknown()).optional(), value: z.unknown().optional() });
const cardActionSchema = z.union([z.strictObject({ say: z.string().min(1).max(200) }), pluginPageActionSchema]);

export function createApp(d: AppDeps) {
  const pluginUi = d.pluginUi ?? new PluginUiAccess();
  /** アプリから始めたログインの state。戻り先をアプリにする（10 分で忘れる） */
  const appLogins = new Map<string, number>();
  const rememberAppLogin = (url: string) => {
    const state = new URL(url).searchParams.get("state");
    if (!state) return;
    const now = Date.now();
    for (const [k, at] of appLogins) if (now - at > 10 * 60_000) appLogins.delete(k);
    if (appLogins.size >= 100) appLogins.delete(appLogins.keys().next().value!);
    appLogins.set(state, now);
  };
  const app = new Hono<{ Variables: AuthVariables }>();

  app.onError((err, c) => {
    if (err instanceof KarakuriError) return c.json({ error: { code: err.code, message: err.message, details: err.details } }, STATUS[err.code]);
    if (err instanceof ZodError) return c.json({ error: { code: "invalid", message: "入力が不正です", details: err.issues } }, 400);
    d.logger.error("unhandled error", { path: c.req.path, error: String(err), stack: (err as Error).stack });
    return c.json({ error: { code: "internal", message: "internal error" } }, 500);
  });

  app.get("/healthz", (c) => c.json({ ok: true, version: d.version }));

  app.route("/auth", d.auth.routes());
  app.use("/v1/*", d.auth.apiMiddleware());

  // ── MCP の OAuth ─────────────────────────────────────
  /** 認可サーバーが読みに来るので、ログインなし。秘密は入っていない */
  app.get(CLIENT_METADATA_PATH, (c) => {
    const origin = d.auth.publicOrigin(c);
    return c.json({ client_id: `${origin}${CLIENT_METADATA_PATH}`, ...clientMetadata(`${origin}${OAUTH_CALLBACK}`) });
  });
  app.get(OAUTH_CALLBACK, d.auth.pageMiddleware(), async (c) => {
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    let result: string;
    const state = new URL(c.req.url).searchParams.get("state");
    const toApp = !!state && appLogins.delete(state);
    try {
      const { providerId } = await d.tools.finishLogin(new URL(c.req.url).searchParams, c.get("user").sub);
      result = `login=ok&provider=${encodeURIComponent(providerId)}`;
    } catch (e) {
      const why = e instanceof KarakuriError ? (e.details as { login?: LoginFailure } | undefined)?.login : undefined;
      d.logger.warn("tool login failed", { error: e instanceof KarakuriError ? e.message : "internal" });
      result = `login=${why ?? "failed"}`;
    }
    return c.redirect(toApp ? `${APP_TOOL_LOGIN_RETURN}?${result}` : `/settings/tools?${result}`);
  });

  app.get("/v1/me", (c) => c.json({ ...c.get("user"), via: c.get("authVia") }));

  // ── personal api tokens ──────────────────────────────
  app.get("/v1/tokens", async (c) => c.json({ tokens: await d.auth.tokenStore().list() }));
  app.post("/v1/tokens", async (c) => {
    const input = await body(c, apiTokenCreateSchema);
    const user = c.get("user");
    if (!user.email) throw new KarakuriError("invalid", "メールアドレスのないアカウントではトークンを発行できません");
    return c.json(await d.auth.tokenStore().create({ ...user, email: user.email }, input.label), 201);
  });
  app.delete("/v1/tokens/:id", async (c) => {
    const id = c.req.param("id");
    if (!(await d.auth.tokenStore().delete(id))) throw notFound("token", id);
    return c.body(null, 204);
  });

  // ── voice (speech.cpp / chibi / multi-provider) ──────
  const requireVoice = () => {
    if (!d.voice) throw new KarakuriError("invalid", "音声機能が初期化されていません");
    return d.voice;
  };
  app.get("/v1/voice/status", async (c) => c.json(await requireVoice().status()));
  app.put("/v1/voice/config", async (c) => {
    const input = await body(c, voiceConfigPatchSchema);
    return c.json(await requireVoice().updateConfig(input));
  });

  app.get("/v1/voice/providers", async (c) => c.json(await requireVoice().listProviders()));
  app.post("/v1/voice/providers", async (c) => {
    const input = await body(c, voiceProviderConfigSchema);
    return c.json(await requireVoice().createProvider(input), 201);
  });
  app.post("/v1/voice/providers/probe", async (c) => {
    const input = await body(c, voiceProviderProbeSchema);
    const cfg: VoiceProviderConfig =
      input.kind === "speech.cpp"
        ? { id: input.id ?? "probe", name: input.name ?? "speech.cpp", kind: "speech.cpp", baseUrl: input.baseUrl }
        : {
            id: input.id ?? "probe",
            name: input.name ?? "chibi",
            kind: "chibi",
            ...(input.defaultQuant ? { defaultQuant: input.defaultQuant } : {}),
            ...(input.yomiModelId ? { yomiModelId: input.yomiModelId } : {}),
          };
    return c.json(await requireVoice().probeProviderConfig(cfg));
  });
  app.put("/v1/voice/providers/:id", async (c) => {
    const input = await body(c, voiceProviderUpdateSchema);
    return c.json(await requireVoice().updateProvider(c.req.param("id"), input));
  });
  app.delete("/v1/voice/providers/:id", async (c) => {
    const force = c.req.query("force") === "true" || c.req.query("force") === "1";
    await requireVoice().deleteProvider(c.req.param("id"), { force });
    return c.body(null, 204);
  });
  app.post("/v1/voice/providers/:id/probe", async (c) => c.json(await requireVoice().probeProvider(c.req.param("id"))));

  app.get("/v1/voice/models", async (c) => {
    const rawTask = c.req.query("task");
    const task =
      rawTask === "asr" || rawTask === "vad" || rawTask === "tts" || rawTask === "yomi"
        ? (rawTask as VoiceModelTask)
        : undefined;
    const providerId = c.req.query("providerId") || undefined;
    return c.json(await requireVoice().listModels({ ...(task ? { task } : {}), ...(providerId ? { providerId } : {}) }));
  });
  app.post("/v1/voice/providers/:id/models/upload", async (c) => {
    const len = Number(c.req.header("content-length"));
    if (Number.isFinite(len) && len > MAX_VOICE_MODEL_UPLOAD_BYTES) {
      throw new KarakuriError("invalid", "アップロードサイズが上限（100 MB）を超えています");
    }
    if (!c.req.header("content-type")?.startsWith("multipart/form-data")) {
      throw new KarakuriError("invalid", "multipart/form-data で .gguf ファイルを送信してください");
    }
    const form = await c.req.formData().catch(() => {
      throw new KarakuriError("invalid", "multipart/form-data として解釈できません");
    });
    const fileEntry = form.get("file");
    if (!(fileEntry instanceof File)) {
      throw new KarakuriError("invalid", "file フィールドに .gguf ファイルを指定してください");
    }
    const bytes = new Uint8Array(await fileEntry.arrayBuffer());
    const rawId = typeof form.get("id") === "string" ? String(form.get("id")).trim() || undefined : undefined;
    const rawName = typeof form.get("name") === "string" ? String(form.get("name")).trim() : "";
    const rawTask = typeof form.get("task") === "string" ? String(form.get("task")).trim() : "tts";
    const task = rawTask === "yomi" || rawTask === "asr" ? rawTask : "tts";
    const rawYomi = typeof form.get("yomiModelId") === "string" ? String(form.get("yomiModelId")).trim() || undefined : undefined;
    let voices: string[] | undefined;
    const rawVoices = form.get("voices");
    if (typeof rawVoices === "string" && rawVoices.trim()) {
      const trimmed = rawVoices.trim();
      if (trimmed.startsWith("[")) {
        try {
          const parsed = JSON.parse(trimmed);
          if (Array.isArray(parsed)) {
            voices = parsed.map((v) => String(v).trim()).filter(Boolean);
          }
        } catch {
          throw new KarakuriError("invalid", "voices は JSON 配列またはカンマ区切り文字列にしてください");
        }
      } else {
        voices = trimmed.split(",").map((s) => s.trim()).filter(Boolean);
      }
    }
    const created = await requireVoice().uploadProviderModel(c.req.param("id"), {
      ...(rawId ? { id: rawId } : {}),
      name: rawName || fileEntry.name.replace(/\.gguf$/i, ""),
      task,
      filename: fileEntry.name || "model.gguf",
      bytes,
      ...(voices && voices.length > 0 ? { voices } : {}),
      ...(rawYomi ? { yomiModelId: rawYomi } : {}),
    });
    return c.json(created, 201);
  });
  app.post("/v1/voice/providers/:id/models/import-url", async (c) => {
    const input = await body(c, voiceModelImportUrlSchema);
    const created = await requireVoice().importProviderModelFromUrl(c.req.param("id"), input);
    return c.json(created, 201);
  });
  app.patch("/v1/voice/providers/:id/models/:modelId", async (c) => {
    const input = await body(c, voiceModelUpdateSchema);
    return c.json(await requireVoice().updateProviderModel(c.req.param("id"), c.req.param("modelId"), input));
  });
  app.delete("/v1/voice/providers/:id/models/:modelId", async (c) => {
    const force = c.req.query("force") === "true" || c.req.query("force") === "1";
    await requireVoice().deleteProviderModel(c.req.param("id"), c.req.param("modelId"), { force });
    return c.body(null, 204);
  });

  const requireFocusVoices = () => {
    if (!d.focusVoices) throw new KarakuriError("invalid", "音声機能が初期化されていません");
    return d.focusVoices;
  };
  app.get("/v1/voice/focus-voices", async (c) => c.json(await requireFocusVoices().state()));
  app.post(
    "/v1/voice/focus-voices",
    bodyLimit({ maxSize: MAX_FOCUS_VOICE_REQUEST_BYTES, onError: () => { throw new KarakuriError("invalid", "音声が大きすぎます。60 秒までのモノラル WAV にしてください"); } }),
    async (c) => {
      const form = await c.req.formData().catch(() => {
        throw new KarakuriError("invalid", "multipart/form-data として解釈できません");
      });
      const file = form.get("file");
      const name = form.get("name");
      if (!(file instanceof File)) throw new KarakuriError("invalid", "file に WAV ファイルを指定してください");
      return c.json(await requireFocusVoices().add(typeof name === "string" ? name : "", new Uint8Array(await file.arrayBuffer())), 201);
    },
  );
  app.post("/v1/voice/focus-voices/restart", async (c) => c.json(await requireFocusVoices().restart()));
  app.get("/v1/voice/focus-voices/:id/audio", async (c) =>
    c.body(Uint8Array.from(requireFocusVoices().audio(c.req.param("id"))), 200, { "Content-Type": "audio/wav", "Cache-Control": "no-store" }),
  );
  app.delete("/v1/voice/focus-voices/:id", async (c) => {
    await requireFocusVoices().remove(c.req.param("id"));
    return c.body(null, 204);
  });

  app.post("/v1/voice/test", async (c) => {
    const input = await body(c, voiceTestSchema);
    return c.json(await requireVoice().status(input.baseUrl));
  });
  app.post("/v1/voice/tts", async (c) => {
    const input = await body(c, voiceTtsSchema);
    const stream = await requireVoice().synthesizePreview({
      text: input.text,
      agentId: input.agentId,
      providerIdOverride: input.providerId,
      modelIdOverride: input.modelId,
      baseUrlOverride: input.baseUrl,
      ttsOverride: input.tts,
      responseFormat: input.responseFormat,
      signal: c.req.raw.signal,
    });
    const readable = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          for await (const chunk of stream.chunks) {
            controller.enqueue(chunk);
          }
          controller.close();
        } catch (err) {
          controller.error(err);
        }
      },
    });
    return new Response(readable, {
      status: 200,
      headers: {
        "Content-Type": input.responseFormat === "pcm" ? "audio/pcm" : "audio/wav",
        "X-Sample-Rate": String(stream.sampleRate),
        "Cache-Control": "no-store",
      },
    });
  });

  // ── settings ─────────────────────────────────────────
  app.get("/v1/settings", async (c) => c.json(await d.config.getSettings()));
  app.put("/v1/settings", async (c) => {
    const input = await body(c, settingsInputSchema);
    const next = await d.config.updateSettings(input);
    if (input.timezone) await d.schedules.timezoneChanged();
    return c.json(next);
  });

  // ── catalog ──────────────────────────────────────────
  app.get("/v1/catalog/providers", (c) => c.json(d.config.catalogProviders()));
  app.get("/v1/catalog/providers/:catalog/models", (c) => c.json(d.config.catalogModels(c.req.param("catalog"))));

  // ── providers ────────────────────────────────────────
  app.get("/v1/providers", async (c) => c.json(await d.config.listProviders()));
  app.post("/v1/providers", async (c) => c.json(await d.config.putProvider(await body(c, providerInputSchema)), 201));
  app.post("/v1/providers/from-catalog", async (c) => {
    const b = await body(c, providerFromCatalogSchema);
    return c.json(await d.config.createProviderFromCatalog(b.catalog, b.id, b.apiKeyEnv), 201);
  });
  app.get("/v1/providers/:id", async (c) => c.json(await d.config.getProvider(c.req.param("id"))));
  app.put("/v1/providers/:id", async (c) => {
    const b = await body(c, providerInputSchema.omit({ id: true }));
    return c.json(await d.config.putProvider({ ...b, id: c.req.param("id") }));
  });
  app.delete("/v1/providers/:id", async (c) => {
    await d.config.deleteProvider(c.req.param("id"));
    return c.body(null, 204);
  });
  app.put("/v1/providers/:id/secret", async (c) => {
    await d.config.setProviderSecret(c.req.param("id"), (await body(c, providerSecretSchema)).apiKey);
    return c.body(null, 204);
  });
  app.delete("/v1/providers/:id/secret", async (c) => {
    await d.config.deleteProviderSecret(c.req.param("id"));
    return c.body(null, 204);
  });
  app.post("/v1/providers/:id/discover", async (c) => {
    const b = await body(c, discoverSchema);
    return c.json(await d.config.discoverModels(c.req.param("id"), b.register));
  });
  app.post("/v1/providers/:id/test", async (c) => c.json(await d.config.testProvider(c.req.param("id"), c.req.query("model"))));

  // ── models（ID に / を含むのでワイルドカードで受ける） ──
  app.get("/v1/models", async (c) => c.json(await d.config.listModels()));
  app.post("/v1/models", async (c) => c.json(await d.config.putModel(await body(c, modelInputSchema)), 201));
  app.post("/v1/models/:id{.+}/detect-thinking", async (c) => c.json(await d.config.detectThinking(c.req.param("id"))));
  app.get("/v1/models/:id{.+}", async (c) => c.json(await d.config.getModel(c.req.param("id"))));
  app.put("/v1/models/:id{.+}", async (c) => {
    const b = await body(c, modelInputSchema.omit({ id: true }));
    return c.json(await d.config.putModel(b, c.req.param("id")));
  });
  app.delete("/v1/models/:id{.+}", async (c) => {
    await d.config.deleteModel(c.req.param("id"));
    return c.body(null, 204);
  });

  // ── agents ───────────────────────────────────────────
  app.get("/v1/agents", async (c) => c.json(await d.config.listAgents()));
  app.post("/v1/agents", async (c) => c.json(await d.config.putAgent(await body(c, agentInputSchema)), 201));
  app.get("/v1/agents/:id", async (c) => c.json(await d.config.getAgent(c.req.param("id"))));
  app.put("/v1/agents/:id", async (c) => {
    const b = await body(c, agentInputSchema.omit({ id: true }));
    return c.json(await d.config.putAgent({ ...b, id: c.req.param("id") }));
  });
  app.delete("/v1/agents/:id", async (c) => {
    await d.bots.deleteBot(c.req.param("id")); // チャット用エージェントなら 409
    return c.body(null, 204);
  });

  /** 道具に渡す秘密の値（環境変数）。項目は tools[].settings で決め、値だけをここで入れる */
  app.get("/v1/agents/:id/tool-secrets", async (c) => c.json(await d.tools.agentSecrets(c.req.param("id"))));
  app.put("/v1/agents/:id/tool-secrets/:name", async (c) => {
    await d.tools.setAgentSecret(c.req.param("id"), c.req.param("name"), (await body(c, toolSecretSchema)).value);
    return c.body(null, 204);
  });

  /** 画像ファイルをそのまま送るか（Content-Type: image/*、色は ?color=）、JSON の {image: data URL, color?} で送る */
  app.put("/v1/agents/:id/avatar", async (c) => {
    const id = c.req.param("id");
    if (c.req.header("content-type")?.includes("json")) return c.json(await d.config.setAvatar(id, await body(c, avatarSchema)));
    const data = Buffer.from(await c.req.arrayBuffer());
    const type = imageType(data);
    if (!type) throw new KarakuriError("invalid", "JPEG・PNG・WebP の画像を送ってください");
    if (data.length > MAX_AVATAR_BYTES) throw new KarakuriError("invalid", "画像は 512KB までです。256px ほどに縮めてください");
    const color = c.req.query("color");
    const avatar = avatarSchema.parse({ image: `data:${type};base64,${data.toString("base64")}`, ...(color ? { color: avatarColorSchema.parse(color) } : {}) });
    return c.json(await d.config.setAvatar(id, avatar));
  });
  app.get("/v1/agents/:id/avatar", async (c) => {
    const { avatar } = await d.config.getAgent(c.req.param("id"));
    if (!avatar) throw new KarakuriError("not_found", "アイコンが設定されていません");
    const [head, data] = avatar.image.split(",") as [string, string];
    return c.body(Buffer.from(data, "base64"), 200, { "content-type": head.slice(5, head.indexOf(";")), "x-content-type-options": "nosniff" });
  });
  app.delete("/v1/agents/:id/avatar", async (c) => {
    await d.config.setAvatar(c.req.param("id"), null);
    return c.body(null, 204);
  });

  /** 使うスキルだけを変える */
  app.put("/v1/agents/:id/skills", async (c) => c.json(await d.config.setSkills(c.req.param("id"), (await body(c, agentSkillsSchema)).skills)));

  // ── skills ───────────────────────────────────────────
  app.use("/v1/skills/*", bodyLimit({ maxSize: MAX_SKILL_REQUEST_BYTES, onError: () => { throw new KarakuriError("invalid", "送る量が多すぎます。1 つのスキルは合計 20 MB までです"); } }));
  app.get("/v1/skills", async (c) => c.json(await d.skills.list()));
  /** JSON なら SKILL.md だけ。multipart なら、name と、項目の名前を相対パスにしたファイル */
  app.post("/v1/skills", async (c) => {
    if (!c.req.header("content-type")?.startsWith("multipart/form-data")) {
      const { name, content } = await body(c, skillCreateSchema);
      return c.json(await d.skills.add(name, [{ path: "SKILL.md", data: new TextEncoder().encode(content) }]), 201);
    }
    const form = await c.req.formData().catch(() => {
      throw new KarakuriError("invalid", "multipart/form-data として解釈できません");
    });
    let name = "";
    const files: { path: string; data: Uint8Array }[] = [];
    for (const [key, value] of form.entries()) {
      if (typeof value !== "string") files.push({ path: key, data: new Uint8Array(await value.arrayBuffer()) });
      else if (key === "name") name = value;
    }
    return c.json(await d.skills.add(name, files), 201);
  });
  app.get("/v1/skills/:name", async (c) => c.json(await d.skills.get(c.req.param("name"))));
  app.put("/v1/skills/:name", async (c) => {
    const { content, revision } = await body(c, skillUpdateSchema);
    return c.json(await d.skills.update(c.req.param("name"), content, revision));
  });
  app.delete("/v1/skills/:name", async (c) => {
    await d.skills.delete(c.req.param("name"));
    return c.body(null, 204);
  });
  /** 版は ETag で返し、If-Match で送られたものと違えば 409 にする */
  app.get("/v1/skills/:name/files/:path{.+}", async (c) => {
    const f = await d.skills.readFile(c.req.param("name"), c.req.param("path"));
    // 中身はユーザーが置いたもの。ブラウザに HTML として開かせない
    return c.body(Buffer.from(f.data), 200, { "content-type": f.text ? "text/plain; charset=utf-8" : "application/octet-stream", "x-content-type-options": "nosniff", etag: `"${f.revision}"` });
  });
  app.put("/v1/skills/:name/files/:path{.+}", async (c) => {
    const revision = c.req.header("if-match")?.replace(/^(W\/)?"(.*)"$/, "$2");
    const r = await d.skills.writeFile(c.req.param("name"), c.req.param("path"), new Uint8Array(await c.req.arrayBuffer()), revision);
    return c.json(r, 200, { etag: `"${r.revision}"` });
  });
  app.delete("/v1/skills/:name/files/:path{.+}", async (c) => {
    await d.skills.deleteFile(c.req.param("name"), c.req.param("path"));
    return c.body(null, 204);
  });

  // ── tools ────────────────────────────────────────────
  app.get("/v1/tool-kinds", (c) => c.json(d.tools.kinds()));
  app.get("/v1/tool-providers", async (c) => c.json(await d.tools.list()));
  app.post("/v1/tool-providers", async (c) => c.json(await d.tools.create(await body(c, toolProviderInputSchema)), 201));
  app.get("/v1/tool-providers/:id", async (c) => c.json(await d.tools.get(c.req.param("id"))));
  app.put("/v1/tool-providers/:id", async (c) => c.json(await d.tools.update(c.req.param("id"), await body(c, toolProviderUpdateSchema))));
  app.delete("/v1/tool-providers/:id", async (c) => {
    await d.tools.delete(c.req.param("id"));
    return c.body(null, 204);
  });
  app.put("/v1/tool-providers/:id/secrets/:name", async (c) => {
    await d.tools.setSecret(c.req.param("id"), c.req.param("name"), (await body(c, toolSecretSchema)).value);
    return c.body(null, 204);
  });
  app.delete("/v1/tool-providers/:id/secrets/:name", async (c) => {
    await d.tools.deleteSecret(c.req.param("id"), c.req.param("name"));
    return c.body(null, 204);
  });
  /** 開く URL を返す。許可すると /oauth/callback に戻る */
  app.post("/v1/tool-providers/:id/login", async (c) => {
    const { returnTo } = c.req.header("content-type")?.includes("json") ? await body(c, toolLoginSchema) : {};
    const started = await d.tools.startLogin(c.req.param("id"), { redirectUrl: `${d.auth.publicOrigin(c)}${OAUTH_CALLBACK}`, userId: c.get("user").sub });
    if (returnTo === "app") rememberAppLogin(started.url);
    return c.json(started);
  });
  app.delete("/v1/tool-providers/:id/login", async (c) => c.json(await d.tools.logout(c.req.param("id"))));
  /** つながらなくても 200。理由は check.error に入る */
  app.post("/v1/tool-providers/:id/refresh", async (c) => c.json(await d.tools.refresh(c.req.param("id"))));
  app.get("/v1/tool-providers/:id/prompts", async (c) => c.json(await d.tools.prompts(c.req.param("id"))));
  app.get("/v1/tool-providers/:id/resources", async (c) => c.json(await d.tools.resources(c.req.param("id"))));
  app.post("/v1/tool-providers/:id/prompts/get", async (c) => c.json(await d.tools.prompt(c.req.param("id"), await body(c, toolPromptSchema))));
  app.post("/v1/tool-providers/:id/prompts/complete", async (c) => c.json(await d.tools.completePrompt(c.req.param("id"), await body(c, toolPromptCompleteSchema))));
  app.get("/v1/tool-providers/:id/skills", async (c) => c.json(await d.skills.remote(c.req.param("id"), await d.tools.remoteSkills(c.req.param("id")))));
  app.get("/v1/tool-providers/:id/skills/preview", async (c) => c.json(await d.skills.preview(c.req.param("id"), (await d.tools.remoteSkill(c.req.param("id"), c.req.query("uri") ?? "")).skill)));
  app.post("/v1/tool-providers/:id/skills/import", async (c) => {
    const b = await body(c, skillImportSchema);
    const { provider, skill } = await d.tools.remoteSkill(c.req.param("id"), b.uri);
    return c.json(await d.skills.import(provider, skill, b), 201);
  });
  app.get("/v1/tool-providers/:id/logs", async (c) => c.json(await d.tools.logs(c.req.param("id"))));
  app.get("/v1/tool-outputs/:id", async (c) => {
    const text = await d.tools.output(c.req.param("id"));
    return c.text(text, 200, { "x-content-type-options": "nosniff" });
  });
  /** 道具が作ったファイル。画像だけをその場で見せ、ほかは保存させる（SVG などで、karakuri の中でスクリプトが動かないように） */
  app.get("/v1/tool-files/:id", async (c) => {
    const f = await d.tools.file(c.req.param("id"));
    const inline = INLINE_IMAGES.has(f.mimeType) && c.req.query("download") === undefined;
    const name = encodeURIComponent(f.name);
    return c.body(Buffer.from(f.data), 200, {
      "content-type": inline ? f.mimeType : "application/octet-stream",
      "content-disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${name}`,
      "content-security-policy": "default-src 'none'; sandbox",
      "x-content-type-options": "nosniff",
      // 中身は変わらない
      "cache-control": "private, max-age=31536000, immutable",
    });
  });

  // ── apps（サーバーが用意した画面） ────────────────────
  app.get("/v1/apps/:id", async (c) => c.json(await d.apps.get(c.req.param("id"))));
  /** 中身は外部のもの。CSP の sandbox で、直接開いても karakuri とは別の場所として動く */
  app.get("/v1/apps/:id/frame", async (c) => {
    const { html, csp } = await d.apps.frame(c.req.param("id"));
    return c.html(html, 200, {
      "content-security-policy": csp,
      "cache-control": "private, no-store, no-transform",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "permissions-policy": "camera=(), microphone=(), geolocation=(), clipboard-write=()",
    });
  });
  app.post("/v1/apps/:id/allow", async (c) => c.json(await d.apps.allow(c.req.param("id"))));
  app.post("/v1/apps/:id/tools", async (c) => c.json(await d.apps.call(c.req.param("id"), await body(c, appToolCallSchema))));

  // ── questions（道具の途中の質問） ─────────────────────
  app.get("/v1/questions", (c) => c.json(d.questions.list()));
  app.post("/v1/questions/:id", async (c) => {
    d.questions.answer(c.req.param("id"), await body(c, questionAnswerSchema));
    return c.body(null, 204);
  });

  // ── approvals（承認を待つ道具の呼び出し） ─────────────
  app.get("/v1/approvals", async (c) => c.json(await d.approvals.list()));
  app.post("/v1/approvals/:id", async (c) => {
    const b = await body(c, approvalDecisionSchema);
    const id = c.req.param("id");
    return c.json(b.decision === "question" ? await d.approvals.question(id, b.text) : await d.approvals.decide(id, b.decision, b));
  });

  // ── groups（Bot がやりとりできる範囲） ────────────────
  // ── 端末への通知 ──
  app.get("/v1/push", async (c) => c.json(await d.notifications.info()));
  app.post("/v1/push/devices", async (c) => {
    const { target, label } = await body(c, pushDeviceInputSchema);
    if (target.kind === "web") {
      // 画面からの要求では、Origin が公開 URL と一致することを確かめてある
      const origin = c.get("authVia") === "session" ? c.req.header("origin") : undefined;
      if (!origin) throw new KarakuriError("invalid", "Web の通知は、karakuri の画面から登録してください");
      return c.json(await d.notifications.register({ ...target, origin }, label, c.get("user").email), 201);
    }
    return c.json(await d.notifications.register(target, label, c.get("user").email), 201);
  });
  app.delete("/v1/push/devices/:id", async (c) => {
    await d.notifications.unregister(c.req.param("id"));
    return c.body(null, 204);
  });
  app.post("/v1/push/devices/:id/test", async (c) => c.json(await d.notifications.test(c.req.param("id"))));
  app.post("/v1/notifications/seen", async (c) => {
    d.notifications.seen((await body(c, notificationsSeenSchema)).ids);
    return c.body(null, 204);
  });

  app.get("/v1/groups", async (c) => c.json(await d.config.listGroups()));
  app.post("/v1/groups", async (c) => c.json(await d.config.createGroup((await body(c, groupCreateSchema)).name), 201));
  app.patch("/v1/groups/:id", async (c) => c.json(await d.config.updateGroup(c.req.param("id"), await body(c, groupUpdateSchema))));
  app.delete("/v1/groups/:id", async (c) => {
    await d.config.deleteGroup(c.req.param("id"));
    return c.body(null, 204);
  });

  // ── bots（Bot ごとに 1 本の会話を続ける） ────────────
  app.get("/v1/bots", async (c) => c.json(await d.bots.listViews()));
  app.post("/v1/bots", async (c) => c.json(await d.config.putAgent(await body(c, agentInputSchema), { kind: "bot" }), 201));
  /** すべての Bot を止め、順番待ちも取り消す */
  app.post("/v1/bots/abort-all", async (c) => {
    d.schedules.abortAll(); // 止めた後に、スクリプトの結果で動き出さないように
    return c.json(await d.bots.abortAll());
  });
  app.get("/v1/bots/:id", async (c) => c.json(await d.bots.view(await d.bots.getBot(c.req.param("id")))));
  app.put("/v1/bots/:id", async (c) => {
    const b = await body(c, agentInputSchema.omit({ id: true }));
    return c.json(await d.config.putAgent({ ...b, id: c.req.param("id") }, { kind: "bot" }));
  });
  app.delete("/v1/bots/:id", async (c) => {
    await d.bots.getBot(c.req.param("id"));
    await d.bots.deleteBot(c.req.param("id"));
    return c.body(null, 204);
  });
  app.get("/v1/bots/:id/chat", async (c) => c.json(await d.bots.getChat(c.req.param("id"))));
  app.get("/v1/bots/:id/chat/messages", async (c) => c.json(await d.bots.listMessages(c.req.param("id"), messagePageSchema.parse(c.req.query()))));
  /** 受け付けたらすぐ返す。進み具合は /v1/events か /v1/runs/:runId/events で受け取る */
  app.post("/v1/bots/:id/chat/messages", async (c) => {
    const { override, attachments, ...input } = await body(c, botSendSchema);
    const r = await d.bots.send(c.req.param("id"), attachImages(input, attachments), { override });
    forgetAttachments(attachments);
    return c.json(r, 202);
  });
  // 入力中の下書き。長期記憶を先に探しておく。結果は返さない
  // 会話のカードが押された。発言として送るボタンのほかは、カードを出したプラグインに渡す
  app.post("/v1/messages/:id/card", async (c) => {
    const req = await body(c, cardActionSchema);
    const messageId = c.req.param("id");
    const to = await d.bots.cardAction(messageId, req);
    return c.json(to && !("say" in req) ? await requirePlugins().cardAction(to.pluginId, { ...req, botId: to.botId, messageId }) : {});
  });
  app.post("/v1/bots/:id/chat/draft", async (c) => {
    await d.bots.draft(c.req.param("id"), (await body(c, draftSchema)).text);
    return c.body(null, 204);
  });
  app.post("/v1/bots/:id/chat/abort", async (c) => c.json(await d.bots.abort(c.req.param("id"))));
  app.post("/v1/bots/:id/chat/read", async (c) => {
    await d.bots.markRead(c.req.param("id"));
    return c.body(null, 204);
  });
  // 外のサーバーのリソースの購読
  const botId = async (c: Context) => (await d.bots.getBot(c.req.param("id")!)).id;
  app.get("/v1/bots/:id/subscriptions", async (c) => c.json(await d.subscriptions.list(await botId(c))));
  app.post("/v1/bots/:id/subscriptions", async (c) => c.json(await d.subscriptions.create(await botId(c), await body(c, subscriptionInputSchema)), 201));
  app.put("/v1/bots/:id/subscriptions/:sub", async (c) => c.json(await d.subscriptions.update(await botId(c), c.req.param("sub"), await body(c, subscriptionUpdateSchema))));
  app.delete("/v1/bots/:id/subscriptions/:sub", async (c) => {
    await d.subscriptions.delete(await botId(c), c.req.param("sub"));
    return c.body(null, 204);
  });
  // 予定
  app.get("/v1/schedules", async (c) => c.json(await d.schedules.listAll()));
  app.post("/v1/schedules/preview", async (c) => {
    const { cron, timezone } = await body(c, schedulePreviewSchema);
    return c.json({ runs: await d.schedules.preview(cron, timezone) });
  });
  app.get("/v1/bots/:id/schedules", async (c) => c.json(await d.schedules.list(await botId(c))));
  app.post("/v1/bots/:id/schedules", async (c) => c.json(await d.schedules.create(await botId(c), await body(c, scheduleInputSchema)), 201));
  app.put("/v1/bots/:id/schedules/:sid", async (c) => c.json(await d.schedules.update(await botId(c), c.req.param("sid"), await body(c, scheduleUpdateSchema))));
  app.delete("/v1/bots/:id/schedules/:sid", async (c) => {
    await d.schedules.delete(await botId(c), c.req.param("sid"));
    return c.body(null, 204);
  });
  app.post("/v1/bots/:id/schedules/:sid/run", async (c) => c.json(await d.schedules.run(await botId(c), c.req.param("sid")), 202));
  app.post("/v1/bots/:id/schedules/:sid/confirm", async (c) => c.json(await d.schedules.confirm(await botId(c), c.req.param("sid"), (await body(c, scheduleConfirmSchema)).instruction)));
  app.get("/v1/bots/:id/schedules/:sid/runs", async (c) => c.json(await d.schedules.runs(await botId(c), c.req.param("sid"))));
  // 裏で動いている処理
  app.get("/v1/bots/:id/jobs", async (c) => c.json(await d.tools.jobs((await d.bots.getBot(c.req.param("id"))).id)));
  app.get("/v1/bots/:id/jobs/:jobId", async (c) => c.json(await d.tools.job((await d.bots.getBot(c.req.param("id"))).id, c.req.param("jobId"))));
  app.post("/v1/bots/:id/jobs/:jobId/stop", async (c) => c.json(await d.tools.stopJob((await d.bots.getBot(c.req.param("id"))).id, c.req.param("jobId"))));
  // 画面のファイラー。作業フォルダ（Bot とチャット用エージェント）と、グループの共有フォルダ。パスは根からの相対
  const agentFiles = async (c: Context) => {
    const dir = await d.tools.workDir(c.req.param("id")!);
    if (!dir) throw new KarakuriError("not_found", "作業フォルダがありません。「コマンドとファイル」の道具を選ぶと作られます");
    return new Workspace(dir);
  };
  const shares = () => {
    if (!d.shares) throw new KarakuriError("not_found", "共有フォルダを使えません");
    return d.shares;
  };
  const groupFiles = (c: Context) => shares().workspace(c.req.param("id")!);
  const filePath = (c: Context) => c.req.query("path") ?? "";
  const fileRoutes = (base: string, workspace: (c: Context) => Promise<Workspace>, move: (c: Context, from: string, to: string) => Promise<{ path: string }>) => {
    app.use(
      `${base}/*`,
      bodyLimit({ maxSize: MAX_WORKSPACE_FILE_BYTES, onError: () => { throw new KarakuriError("invalid", `ファイルが大きすぎます。${MAX_WORKSPACE_FILE_BYTES / 1024 / 1024} MB までです`); } }),
    );
    app.get(`${base}`, async (c) => c.json(await (await workspace(c)).list(filePath(c))));
    app.delete(`${base}`, async (c) => {
      await (await workspace(c)).remove(filePath(c));
      return c.body(null, 204);
    });
    /** 中身はそのまま。画像だけをその場で見せ、文字は text/plain、ほかは保存させる（HTML や SVG が karakuri の中で動かないように） */
    app.get(`${base}/content`, async (c) => {
      const path = filePath(c);
      const f = await (await workspace(c)).read(path);
      const download = c.req.query("download") !== undefined;
      const inline = !download && (INLINE_IMAGES.has(f.mimeType) || f.text);
      const name = encodeURIComponent(path.split("/").pop() || "file");
      return c.body(Buffer.from(f.data), 200, {
        "content-type": download ? "application/octet-stream" : f.mimeType,
        "content-disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${name}`,
        "content-security-policy": "default-src 'none'; sandbox",
        "x-content-type-options": "nosniff",
        "cache-control": "no-store",
        etag: `"${f.revision}"`,
      });
    });
    /** 中身をそのまま送る。If-Match で、開いた後にほかが変えていれば 409。If-None-Match: * で、すでにあれば 409 */
    app.put(`${base}/content`, async (c) => {
      const revision = c.req.header("if-match")?.replace(/^(W\/)?"(.*)"$/, "$2");
      const create = c.req.header("if-none-match") === "*";
      const r = await (await workspace(c)).write(filePath(c), new Uint8Array(await c.req.arrayBuffer()), { ...(revision ? { revision } : {}), create });
      return c.json(r, 200, { etag: `"${r.revision}"` });
    });
    app.post(`${base}/folder`, async (c) => c.json(await (await workspace(c)).mkdir((await body(c, workspaceFolderSchema)).path), 201));
    app.post(`${base}/move`, async (c) => {
      const b = await body(c, workspaceMoveSchema);
      return c.json(await move(c, b.from, b.to));
    });
  };
  fileRoutes("/v1/agents/:id/files", agentFiles, async (c, from, to) => (await agentFiles(c)).move(from, to));
  fileRoutes("/v1/groups/:id/files", groupFiles, (c, from, to) => shares().move(c.req.param("id")!, from, to));
  // Bot どうしの共有
  app.get("/v1/groups/:id/shares", async (c) => c.json(await shares().list(c.req.param("id"))));
  app.patch("/v1/groups/:id/shares/:shareId", async (c) => {
    const b = await body(c, shareUpdateSchema);
    return c.json(await shares().update(c.req.param("id"), c.req.param("shareId"), { ...(b.to !== undefined ? { to: b.to } : {}), ...(b.access ? { access: b.access } : {}) }));
  });
  app.delete("/v1/groups/:id/shares/:shareId", async (c) => {
    await shares().end(c.req.param("id"), c.req.param("shareId"));
    return c.body(null, 204);
  });
  app.post("/v1/bots/:id/chat/reset", async (c) => {
    await d.bots.reset(c.req.param("id"));
    return c.body(null, 204);
  });

  // ── 長期記憶（設定の「長期記憶」） ──────────────
  const longTerm = () => {
    if (!d.longTerm) throw notFound("長期記憶", "long-term-memory");
    return d.longTerm.admin;
  };
  app.get("/v1/long-term-memory", async (c) => c.json(await longTerm().status()));
  app.get("/v1/long-term-memory/facts", async (c) => c.json(await longTerm().facts(longTermFactsQuerySchema.parse(c.req.query()).state ?? "current")));
  app.patch("/v1/long-term-memory/facts/:id", async (c) => c.json(await longTerm().edit(c.req.param("id"), (await body(c, longTermFactUpdateSchema)).text)));
  app.post("/v1/long-term-memory/facts/:id/forget", async (c) => c.json(await longTerm().forget(c.req.param("id"))));
  app.post("/v1/long-term-memory/facts/:id/restore", async (c) => c.json(await longTerm().restore(c.req.param("id"))));

  // ── bots の中期記憶（今やっていること） ──────────────

  app.get("/v1/bots/:id/memory", async (c) => c.json(await d.memory.list(await botId(c), memoryQuerySchema.parse(c.req.query()).status ?? "active")));
  app.post("/v1/bots/:id/memory", async (c) => c.json(await d.memory.add(await botId(c), await body(c, memoryCreateSchema)), 201));
  app.post("/v1/bots/:id/memory/refresh", async (c) => {
    await d.bots.refreshMemory(await botId(c));
    return c.json({ status: "started" }, 202);
  });
  app.get("/v1/bots/:id/memory/revisions", async (c) => c.json(await d.memory.listRevisions(await botId(c))));
  app.post("/v1/bots/:id/memory/revisions/:rev/restore", async (c) => c.json(await d.memory.restore(await botId(c), c.req.param("rev"))));
  app.patch("/v1/bots/:id/memory/:item", async (c) => c.json(await d.memory.update(await botId(c), c.req.param("item"), await body(c, memoryUpdateSchema))));
  app.delete("/v1/bots/:id/memory/:item", async (c) => {
    await d.memory.remove(await botId(c), c.req.param("item"));
    return c.body(null, 204);
  });

  /** 全チャット共通のイベント。リプレイはしないので、ready を受け取ってから状態を読み直す */
  app.get("/v1/events", (c) => sse(c, (signal) => hubEvents(d.hub, signal)));

  // ── sessions ─────────────────────────────────────────
  app.get("/v1/sessions", async (c) => c.json(await d.chat.listSessions()));
  app.post("/v1/sessions", async (c) => c.json(await d.chat.createSession(await body(c, sessionCreateSchema)), 201));
  app.get("/v1/sessions/:id", async (c) => {
    const s = await d.chat.getSession(c.req.param("id"));
    return c.json({ ...s, activeRunId: d.chat.activeRun(s.id)?.runId ?? null });
  });
  app.patch("/v1/sessions/:id", async (c) => c.json(await d.chat.updateSession(c.req.param("id"), await body(c, sessionUpdateSchema))));
  app.delete("/v1/sessions/:id", async (c) => {
    await d.chat.deleteSession(c.req.param("id"));
    return c.body(null, 204);
  });
  app.get("/v1/sessions/:id/messages", async (c) => c.json(await d.chat.listMessages(c.req.param("id"))));
  // 会話の中身を言葉で探す（左メニュー）。新しい順
  app.get("/v1/search", async (c) => {
    if (!d.search) return c.json({ hits: [] });
    const q = searchQuerySchema.parse(c.req.query());
    return c.json({ hits: await d.search.search(q.q, { kinds: ["chat", "bot"], nsfw: q.nsfw }, q.limit) });
  });

  /** 送信。Accept: text/event-stream（または ?stream=1）なら SSE、そうでなければ完了まで待って JSON */
  app.post("/v1/sessions/:id/draft", async (c) => {
    await d.chat.draft(c.req.param("id"), (await body(c, draftSchema)).text);
    return c.body(null, 204);
  });
  app.post("/v1/sessions/:id/messages", async (c) => {
    const { attachments, ...input } = await body(c, sendSchema);
    const run = await d.chat.send(c.req.param("id"), attachImages(input, attachments));
    forgetAttachments(attachments);
    const wantsStream = c.req.query("stream") === "1" || (c.req.header("accept") ?? "").includes("text/event-stream");
    if (wantsStream) return sse(c, (signal) => runEvents(run.channel, signal));
    const { messages, events } = await run.done;
    const terminal = events.at(-1);
    return c.json({
      runId: run.runId,
      status: terminal?.type === "run.completed" ? "completed" : "failed",
      ...(terminal?.type === "run.failed" ? { error: terminal.error, aborted: terminal.aborted ?? false } : {}),
      ...(terminal?.type === "run.completed" ? { usage: terminal.usage } : {}),
      messages,
    });
  });

  app.post("/v1/sessions/:id/abort", async (c) => c.json(await d.chat.abort(c.req.param("id"))));

  /** 実行イベントの再購読（途中から繋いでも最初からリプレイ） */
  app.get("/v1/runs/:runId/events", async (c) => {
    const ch = d.chat.getRun(c.req.param("runId"));
    if (!ch) throw new KarakuriError("not_found", `run '${c.req.param("runId")}' は見つからないか、保持期間を過ぎています`);
    return sse(c, (signal) => runEvents(ch, signal));
  });

  // ── uploads（docs/uploads.md） ───────────────────────
  const requireUploads = () => {
    if (!d.uploads) throw new KarakuriError("invalid", "ファイルの受け取り口が無効です");
    return d.uploads;
  };
  /** 1 回で受け取る分。区切りの分だけ余裕を持たせる */
  const chunkLimit = bodyLimit({ maxSize: UPLOAD_CHUNK_BYTES + 1024, onError: () => { throw new KarakuriError("invalid", `1 回に送れるのは ${UPLOAD_CHUNK_BYTES / 1024 / 1024} MB までです。分けて送ってください`); } });
  const uploadOwner = async (c: Context): Promise<UploadOwner> => {
    const plugin = c.req.query("plugin");
    if (!plugin) return "app";
    if (!(await requirePlugins().list()).plugins.some((p) => p.id === plugin)) throw notFound("plugin", plugin);
    return `plugin:${plugin}`;
  };
  /** 最初の分（小さいファイルなら全部）を受け取る。name と size はクエリ、種類は Content-Type */
  app.post("/v1/uploads", chunkLimit, async (c) => {
    const size = Number(c.req.query("size"));
    const info = requireUploads().begin(
      { name: c.req.query("name") ?? "", mimeType: (c.req.header("content-type") ?? "").split(";")[0]!.trim(), size, owner: await uploadOwner(c) },
      new Uint8Array(await c.req.arrayBuffer()),
    );
    return c.json(info, 201);
  });
  /** 続きを受け取る。offset は受け取り済みの大きさ（ずれていれば 409 で、正しい値を details.received に返す） */
  app.put("/v1/uploads/:id", chunkLimit, async (c) => {
    const info = requireUploads().append(c.req.param("id"), Number(c.req.query("offset")), new Uint8Array(await c.req.arrayBuffer()), await uploadOwner(c));
    return c.json(info);
  });
  app.delete("/v1/uploads/:id", async (c) => {
    requireUploads().remove(c.req.param("id"), await uploadOwner(c));
    return c.body(null, 204);
  });

  /** 添付の ID を、会話に渡す画像にする。消すのは送れたあと（送れなければ、画面がそのまま送り直せる） */
  function attachImages<T extends { images?: { mimeType: string; data: string }[] }>(input: T, ids: string[] | undefined): T {
    if (!ids?.length) return input;
    const store = requireUploads();
    const images = ids.map((id) => {
      const f = store.get(id, "app");
      if (!f) throw new KarakuriError("invalid", "付けたファイルが見つかりません。期限が切れたかもしれないので、付け直してください", { id });
      if (!INLINE_IMAGES.has(f.mimeType)) throw new KarakuriError("invalid", `${f.name} は付けられません。会話に付けられるのは PNG・JPEG・WebP・GIF の画像だけです`);
      if (f.size > MAX_ATTACHED_IMAGE_BYTES) throw new KarakuriError("invalid", `${f.name} が大きすぎます。画像は ${MAX_ATTACHED_IMAGE_BYTES / 1024 / 1024} MB までです`);
      return { mimeType: f.mimeType, data: readFileSync(f.path).toString("base64") };
    });
    return { ...input, images: [...(input.images ?? []), ...images] };
  }
  function forgetAttachments(ids: string[] | undefined) {
    for (const id of ids ?? []) d.uploads?.remove(id, "app");
  }

  // ── plugins ──────────────────────────────────────────
  const requirePlugins = () => {
    if (!d.plugins) throw new KarakuriError("invalid", "プラグイン機構が無効です");
    return d.plugins;
  };
  app.get("/v1/plugins", async (c) => c.json((await d.plugins?.list()) ?? { plugins: [], pluginsDir: "", configPath: "" }));
  app.post(
    "/v1/plugins",
    bodyLimit({
      maxSize: MAX_PLUGIN_UPLOAD_BYTES,
      onError: () => {
        throw new KarakuriError("invalid", "ファイルが大きすぎます。ZIP は 20 MB までです");
      },
    }),
    async (c) => {
      const pm = requirePlugins();
      if (c.req.header("content-type")?.startsWith("multipart/form-data")) {
        const form = await c.req.formData().catch(() => {
          throw new KarakuriError("invalid", "multipart/form-data として解釈できません");
        });
        const file = form.get("file");
        if (!file || typeof file === "string") throw new KarakuriError("invalid", "file に ZIP ファイルを指定してください");
        const replaceRaw = form.get("replace");
        const replace = replaceRaw === "true" || replaceRaw === "1";
        const bytes = new Uint8Array(await file.arrayBuffer());
        return c.json(await pm.installFromZip(bytes, { filename: file.name || undefined, replace }), 201);
      }
      const input = await body(c, pluginGitInstallSchema);
      return c.json(await pm.installFromGit(input), 201);
    },
  );
  app.put("/v1/plugins/:id", async (c) => c.json(await requirePlugins().updateConfig(c.req.param("id"), await body(c, pluginConfigUpdateSchema))));
  app.put("/v1/plugins/:id/settings", async (c) => c.json(await requirePlugins().updateSettings(c.req.param("id"), await body(c, pluginSettingsUpdateSchema))));
  // アプリ（WebView）でプラグインの画面を開く。券は 1 回・1 分だけ使え、/plugin-ui-host で Cookie に替える
  app.post("/v1/plugins/:id/ui-ticket", async (c) => {
    const id = c.req.param("id");
    const { path } = await body(c, pluginUiTicketSchema);
    if (!d.plugins?.uiAsset(id, path)) throw new KarakuriError("not_found", "このプラグインの画面は見つかりません");
    return c.json({ url: `/plugin-ui-host?ticket=${pluginUi.issue(c.get("user"), id, path)}` });
  });
  // 部品で作る画面。GET で今の画面、POST で操作を送って新しい画面を受け取る
  app.get("/v1/plugins/:id/ui/:page", async (c) => c.json(await requirePlugins().renderPage(c.req.param("id"), c.req.param("page"))));
  app.post("/v1/plugins/:id/ui/:page", async (c) => c.json(await requirePlugins().pageAction(c.req.param("id"), c.req.param("page"), await body(c, pluginPageActionSchema))));
  app.post("/v1/plugins/:id/update", async (c) => c.json(await requirePlugins().updateFromGit(c.req.param("id"))));
  app.delete("/v1/plugins/:id", async (c) => {
    await requirePlugins().uninstall(c.req.param("id"));
    return c.body(null, 204);
  });
  app.get("/v1/plugins/:id/logs", (c) => {
    const logs = d.plugins?.logs(c.req.param("id"));
    if (!logs) throw new KarakuriError("not_found", `プラグイン '${c.req.param("id")}' は見つかりません`);
    return c.json({ logs });
  });

  // プラグイン独自の認証付き API。管理用の /v1/plugins/:id/settings などとぶつからないよう、/api の下に置く。
  // 動的にルーターを引くので、ライブ追加・削除が即反映される
  const dispatchAuthedPlugin = async (c: Context<{ Variables: AuthVariables }>) => {
    const id = c.req.param("id")!;
    const router = d.plugins?.authedRouter(id);
    if (!router) return c.json({ error: { code: "not_found", message: "API がありません" } }, 404);
    // セッションの Cookie と JWT はプラグインに渡さない。ログインユーザーは c.get("user") で読める
    const headers = new Headers(c.req.raw.headers);
    headers.delete("cookie");
    headers.delete("authorization");
    const body = c.req.method !== "GET" && c.req.method !== "HEAD" ? await c.req.arrayBuffer() : undefined;
    return router.fetch(pluginRequest(c.req.url, `/v1/plugins/${id}/api`, c.req.method, headers, body), { user: c.get("user"), authVia: c.get("authVia") });
  };
  app.all("/v1/plugins/:id/api", dispatchAuthedPlugin);
  app.all("/v1/plugins/:id/api/:sub{.+}", dispatchAuthedPlugin);

  // プラグイン独自の公開 API（Webhook 等。ログインなし、ボディ上限と Cache-Control: no-store を強制）
  const dispatchPublicPlugin = async (c: Context) => {
    const id = c.req.param("id");
    const mount = id ? d.plugins?.publicRoute(id) : undefined;
    if (!id || !mount) return c.json({ error: { code: "not_found", message: "API がありません" } }, 404);
    const body = c.req.method !== "GET" && c.req.method !== "HEAD" ? await readLimited(c.req.raw, mount.maxBodyBytes) : undefined;
    // 外のサービスが使う Authorization は残す。karakuri のセッション Cookie だけ外す
    const headers = new Headers(c.req.raw.headers);
    headers.delete("cookie");
    const res = await mount.router.fetch(pluginRequest(c.req.url, `/webhooks/plugins/${id}`, c.req.method, headers, body));
    const out = new Headers(res.headers);
    out.set("Cache-Control", "no-store");
    return new Response(res.body, { status: res.status, headers: out });
  };
  app.all("/webhooks/plugins/:id", dispatchPublicPlugin);
  app.all("/webhooks/plugins/:id/:sub{.+}", dispatchPublicPlugin);

  app.get("/plugin-ui-host", (c) => {
    const r = pluginUi.redeem(c.req.query("ticket"));
    if (!r) return c.text("この画面を開く券が無効です。開き直してください", 403);
    const base = `/plugin-ui/${encodeURIComponent(r.pluginId)}/`;
    setCookie(c, PLUGIN_UI_COOKIE, r.token, { httpOnly: true, secure: d.auth.publicOrigin(c).startsWith("https://"), sameSite: "Lax", path: base, maxAge: r.maxAgeSec });
    const nonce = randomBytes(16).toString("base64");
    const src = base + r.path.split("/").map((s) => encodeURIComponent(s)).join("/");
    return c.html(hostPage(src, r.pluginId, nonce), 200, {
      "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'`,
      "cache-control": "no-store",
      "referrer-policy": "same-origin",
    });
  });

  // Web はログインのセッション、アプリは /plugin-ui-host で渡した、そのプラグインだけの Cookie
  const pluginUiAuth: MiddlewareHandler<{ Variables: AuthVariables }> = async (c, next) => {
    const user = pluginUi.user(getCookie(c, PLUGIN_UI_COOKIE), c.req.param("id") ?? "");
    if (!user) return d.auth.pageMiddleware()(c, next);
    c.set("user", user);
    c.set("authVia", "bearer");
    return next();
  };
  app.get("/plugin-ui/:id/:path{.+}", pluginUiAuth, (c) => {
    const asset = d.plugins?.uiAsset(c.req.param("id"), c.req.param("path"));
    if (!asset) return c.text("Not Found", 404);
    c.header("Content-Security-Policy", asset.csp);
    c.header("X-Content-Type-Options", "nosniff");
    if (asset.isHtml) c.header("Cache-Control", "no-store");
    return c.body(new Uint8Array(asset.data), 200, { "content-type": asset.contentType });
  });

  app.all("/v1/*", (c) => c.json({ error: { code: "not_found", message: "API がありません" } }, 404));

  if (d.webDir && existsSync(join(d.webDir, "index.html"))) mountWeb(app, d.webDir, d.auth);

  return app;
}

/** SPA の配信。アセット（ハッシュ付き）は公開、画面（index.html）はログイン必須 */
function mountWeb(app: Hono<{ Variables: AuthVariables }>, webDir: string, auth: OidcAuth) {
  const root = relative(process.cwd(), webDir) || ".";
  app.use(
    "/assets/*",
    serveStatic({
      root,
      onFound: (_p, c) => {
        c.header("Cache-Control", "public, max-age=31536000, immutable");
      },
    }),
  );
  for (const f of ["favicon.png", "manifest.webmanifest", "icon-192.png", "icon-512.png", "icon-maskable-512.png", "apple-touch-icon.png", "badge.png"]) app.get(`/${f}`, serveStatic({ root }));
  app.get("/sw.js", serveStatic({ root, onFound: (_p, c) => void c.header("Cache-Control", "no-cache") }));
  app.get("*", auth.pageMiddleware(), (c) => {
    c.header("Cache-Control", "no-store");
    // サーバーが用意した画面（iframe）が、自分で外のページへ移ることを防ぐ
    c.header("Content-Security-Policy", "frame-src 'self'");
    // 再ビルドでアセット名が変わっても再起動不要なよう、毎回読む
    return c.html(readFileSync(join(webDir, "index.html"), "utf8"));
  });
}

/** プラグインのルーターに渡す要求。prefix を外し、プラグインからは / 始まりに見せる */
function pluginRequest(rawUrl: string, prefix: string, method: string, headers: Headers, body: ArrayBuffer | undefined): Request {
  const url = new URL(rawUrl);
  const rest = url.pathname.slice(prefix.length);
  url.pathname = rest.startsWith("/") ? rest : `/${rest}`;
  return new Request(url, { method, headers, ...(body !== undefined ? { body } : {}) });
}

/** 本文を上限まで読む。超えたら読むのをやめる（ログインなしの入口で、巨大な本文をメモリに溜めない） */
async function readLimited(req: Request, max: number): Promise<ArrayBuffer> {
  const tooLarge = () => new KarakuriError("invalid", "リクエストの大きさが上限を超えています");
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) throw tooLarge();
  if (!req.body) return new ArrayBuffer(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const ch of chunks) {
    out.set(ch, at);
    at += ch.byteLength;
  }
  return out.buffer;
}

/** 送られた Content-Type ではなく、中身の先頭で判断する */
function imageType(b: Buffer): string | undefined {
  if (b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "image/jpeg";
  if (b.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return "image/png";
  if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return undefined;
}

type SseItem = { type: string; data: unknown };

async function* runEvents(channel: RunChannel, signal: AbortSignal): AsyncGenerator<SseItem> {
  for await (const e of channel.subscribe(signal) as AsyncIterable<RunEvent>) yield { type: e.type, data: e };
}

async function* hubEvents(hub: EventHub, signal: AbortSignal): AsyncGenerator<SseItem> {
  const events: AsyncIterable<ServerEvent> = hub.subscribe(signal); // ready より先に購読を始める
  yield { type: "ready", data: {} };
  for await (const e of events) yield { type: e.event.type, data: e };
}

function sse(c: Context, source: (signal: AbortSignal) => AsyncIterable<SseItem>) {
  // Cloudflare などのプロキシでバッファされないように
  c.header("Cache-Control", "no-cache, no-transform");
  c.header("X-Accel-Buffering", "no");
  return streamSSE(c, async (stream) => {
    const ac = new AbortController();
    stream.onAbort(() => ac.abort()); // 接続が切れても実行は止めない
    const keepalive = setInterval(() => void stream.write(": keepalive\n\n").catch(() => {}), 15_000);
    try {
      let seq = 0;
      for await (const e of source(ac.signal)) {
        await stream.writeSSE({ event: e.type, data: JSON.stringify(e.data), id: String(seq++) });
      }
    } finally {
      ac.abort();
      clearInterval(keepalive);
    }
  });
}
