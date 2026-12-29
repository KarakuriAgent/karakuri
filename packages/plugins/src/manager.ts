import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join, posix, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Hono } from "hono";
import { ZodError } from "zod";
import {
  conflict,
  externalText,
  invalid,
  KarakuriError,
  KeyedLock,
  notFound,
  pluginPolicyAfter,
  systemClock,
  upstream,
  type Clock,
  type HookProvider,
  type Logger,
  type PromptContributor,
  type PushSender,
  type Stores,
  type PluginToolAccess,
  type ToolDriver,
  type ToolPolicy,
} from "@karakuri/core";
import {
  SETTINGS_PAGE_ID,
  verifyHmacSha256,
  type KarakuriPlugin,
  type PluginAuthedRouter,
  type PluginAuthVariables,
  type PluginCapability,
  type PluginContext,
  type PluginInfo,
  type PluginLogLine,
  type PluginManifest,
  type PluginOrigin,
  type PluginCardAction,
  type PluginCardHandler,
  type PluginPageHandler,
  type PluginPartOptions,
  type PluginPartRenderer,
  type PluginPublicRouter,
  type PluginRouteOptions,
  type PluginRuntime,
  type PluginUpload,
  type PluginUploads,
  type PluginSettingsReader,
  type PluginSettingsSpec,
  type PluginSettingsView,
  type PluginStatus,
  type PluginWebSocketResolver,
  type UiActionRequest,
  type UiActionResult,
} from "@karakuri/plugin-sdk";
import { createPluginBotsFacade, createPluginEventsFacade, createPluginModelsFacade, createPluginSecrets, createPluginStorage, createPluginToolsFacade, PLUGIN_SECRET_INDEX_NS, pluginSecretNames, pluginSecretRef, type RuntimeServices } from "./facades.js";
import { discardBackup, discardStage, placeStaged, readOrigin, restoreBackup, stageGit, stageZip, type StagedPlugin, type StageOptions } from "./installer.js";
import { clearRuntimeDir, ensureSdkShim, snapshotPluginDir } from "./runtime-files.js";
import { PluginLogBuffer } from "./log-buffer.js";
import { PARTS_LIMITS, sanitizeUiPage } from "./parts.js";
import {
  assertNotGroupOrWorldWritable,
  isNamespaced,
  PLUGIN_ID_RE,
  readManifest,
  readPluginsConfig,
  RESERVED_PLUGIN_IDS,
  resolveInsideDir,
  type PluginConfigEntry,
  type PluginsConfigFile,
} from "./manifest.js";

interface PluginPart {
  render: PluginPartRenderer;
  shared: boolean;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const SETUP_TIMEOUT_MS = 15_000;
/** 部品で作る画面の render / action の時間の上限 */
const PAGE_TIMEOUT_MS = 15_000;
/** 1 つの画面・カードの中で展開する、登録した部品の数 */
const MAX_PARTS = 50;
const START_TIMEOUT_MS = 15_000;
const STOP_TIMEOUT_MS = 3_000;
const SETTINGS_CHANGE_TIMEOUT_MS = 15_000;
const DEFAULT_PUBLIC_BODY_BYTES = 1024 * 1024;
const MAX_PUBLIC_BODY_BYTES = 10 * 1024 * 1024;

const BUILTIN_DRIVER_KINDS = new Set(["basic", "schedule", "web", "image", "command", "mcp-http", "mcp-command"]);
const BUILTIN_PUSH_KINDS = new Set(["web"]);

const ERROR_STATUS: Record<KarakuriError["code"], 400 | 401 | 404 | 409 | 502> = {
  invalid: 400,
  unauthorized: 401,
  not_found: 404,
  conflict: 409,
  busy: 409,
  upstream: 502,
};

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

export interface PluginManagerOptions {
  pluginsDir: string;
  configPath: string;
  dataDir: string;
  logger: Logger;
  clock?: Clock;
  /** テスト用：インメモリで定義したプラグインを直接差し込む */
  inline?: { manifest: PluginManifest; plugin: KarakuriPlugin; dir?: string; deniedCapabilities?: PluginCapability[]; allowedBots?: string[] }[];
  setupTimeoutMs?: number;
  startTimeoutMs?: number;
  stopTimeoutMs?: number;
  /** 画面から送られたファイルの置き場（docs/uploads.md）。プラグインには、自分の画面から送られたものだけを見せる */
  uploads?: PluginUploadSource;
  /** テスト用：Git クローンと依存インストールの差し替え */
  cloneFn?: StageOptions["cloneFn"];
  installDepsFn?: StageOptions["installDepsFn"];
}

/** 本体の受け取り口（apps/server の UploadStore）のうち、プラグインに渡す分 */
export interface PluginUploadSource {
  get(id: string, owner: `plugin:${string}`): PluginUpload | undefined;
  remove(id: string, owner: `plugin:${string}`): boolean;
}

export interface PublicRouteMount {
  router: PluginPublicRouter;
  maxBodyBytes: number;
}

export interface PluginUiAsset {
  data: Buffer;
  contentType: string;
  csp: string;
  isHtml: boolean;
}

export type PluginInfoWithUi = PluginInfo & {
  uiEntries?: { pages: Record<string, string>; settingsTab?: string };
};

interface ManagedPlugin {
  id: string;
  name: string;
  version: string;
  description?: string;
  source: { kind: "dir" | "external"; path: string };
  origin?: PluginOrigin;
  dir?: string;
  entryPath?: string;
  /** 読み込み直したときに使った複製（pluginsDir/.runtime/<id>-<gen>） */
  runtimeDir?: string;
  manifest?: PluginManifest;
  plugin?: KarakuriPlugin;
  /** テスト用インライン定義か */
  inline?: boolean;
  status: PluginStatus;
  error?: string;
  capabilities: PluginCapability[];
  deniedCapabilities: PluginCapability[];
  allowedBots?: ReadonlySet<string>;
  toolPolicies?: Record<string, ToolPolicy>;
  toolJudge?: { modelId?: string; guide?: string };
  logBuffer: PluginLogBuffer;
  settingsSpec?: PluginSettingsSpec;
  settingsReader?: PluginSettingsReader;
  toolDrivers: ToolDriver[];
  prompts: PromptContributor[];
  hooks: HookProvider[];
  pushSenders: PushSender[];
  authedRouter?: PluginAuthedRouter;
  publicRoute?: PublicRouteMount;
  wsProxy?: PluginWebSocketResolver;
  /** 部品で作る画面（ページ ID ごと） */
  pages: Map<string, PluginPageHandler>;
  parts: Map<string, PluginPart>;
  cardHandler?: PluginCardHandler;
  runtime?: PluginRuntime;
  eventAborts: Set<AbortController>;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${label} が ${Math.round(ms / 1000)} 秒以内に終わりませんでした`)), ms);
    promise.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

const SETTINGS_KV_NS = (pluginId: string) => `__settings:${pluginId}`;
const SETTINGS_KV_KEY = "values";
const SETTINGS_SECRET_REF = (pluginId: string, name: string) => `plugin:${pluginId}:setting:${name}`;

function normalizeUiRelPath(entry: string): string {
  return posix.normalize(entry.replace(/\\/g, "/")).replace(/^\.\//, "");
}

function attachPluginErrorHandler(router: Hono<any>, logger: Logger): void {
  router.onError((err, c) => {
    if (err instanceof KarakuriError) return c.json({ error: { code: err.code, message: err.message, details: err.details } }, ERROR_STATUS[err.code]);
    if (err instanceof ZodError) return c.json({ error: { code: "invalid", message: "入力が不正です", details: err.issues } }, 400);
    logger.error("plugin route error", { path: c.req.path, error: String(err) });
    return c.json({ error: { code: "internal", message: "internal error" } }, 500);
  });
}

export class PluginManager {
  private readonly items = new Map<string, ManagedPlugin>();
  private readonly externalPaths = new Set<string>();
  private readonly lock = new KeyedLock();
  private readonly clock: Clock;
  private configError?: string;
  private stores?: Pick<Stores, "pluginKv" | "pluginDedupe" | "secrets">;
  private runtimeServices?: RuntimeServices;
  private discovered = false;
  private started = false;
  private loadGen = 0;

  constructor(private readonly opts: PluginManagerOptions) {
    this.clock = opts.clock ?? systemClock;
  }

  /** プラグインフォルダと plugins.json を探索し、マニフェストを検証する */
  discover(): void {
    if (this.discovered) return;
    this.discovered = true;
    clearRuntimeDir(this.opts.pluginsDir);

    const { config, error } = readPluginsConfig(this.opts.configPath);
    if (error) {
      this.configError = error;
      this.opts.logger.warn("plugins config rejected", { path: this.opts.configPath, error });
    }

    const candidates = new Map<string, { source: { kind: "dir" | "external"; path: string }; dir: string; cfg?: PluginConfigEntry }>();

    if (existsSync(this.opts.pluginsDir)) {
      let entries: string[] = [];
      try {
        entries = readdirSync(this.opts.pluginsDir);
      } catch (e) {
        this.opts.logger.warn("failed to read plugins dir", { dir: this.opts.pluginsDir, error: String(e) });
      }
      for (const name of entries.sort()) {
        // .staging-* / .backup-* / .runtime と、SDK の中継を置く node_modules は飛ばす
        if (name.startsWith(".") || name === "node_modules") continue;
        const full = join(this.opts.pluginsDir, name);
        try {
          if (!statSync(full).isDirectory()) continue;
        } catch {
          continue;
        }
        candidates.set(name, { source: { kind: "dir", path: full }, dir: full });
      }
    }

    if (!this.configError) {
      for (const [id, cfg] of Object.entries(config.plugins)) {
        if (cfg.path) {
          const abs = resolve(cfg.path);
          this.externalPaths.add(abs);
          candidates.set(id, { source: { kind: "external", path: abs }, dir: abs, cfg });
        } else {
          const existing = candidates.get(id);
          if (existing) {
            existing.cfg = cfg;
          } else {
            candidates.set(id, { source: { kind: "dir", path: join(this.opts.pluginsDir, id) }, dir: join(this.opts.pluginsDir, id), cfg });
          }
        }
      }
    }

    const sortedIds = [...candidates.keys()].sort();
    for (const id of sortedIds) {
      const c = candidates.get(id)!;
      this.items.set(id, this.buildManagedItem(id, c.source, c.dir, c.cfg));
    }

    // テスト用インラインプラグイン
    for (const inline of this.opts.inline ?? []) {
      const id = inline.manifest.id;
      const logBuffer = new PluginLogBuffer(id, this.opts.logger, () => this.clock.now().toISOString());
      const denied = new Set<PluginCapability>(inline.deniedCapabilities ?? []);
      const granted = inline.manifest.capabilities.filter((c) => !denied.has(c));
      this.items.set(id, {
        id,
        name: inline.manifest.name,
        version: inline.manifest.version,
        description: inline.manifest.description,
        source: { kind: "dir", path: inline.dir ?? "<inline>" },
        dir: inline.dir,
        manifest: inline.manifest,
        plugin: inline.plugin,
        inline: true,
        status: "active",
        capabilities: granted,
        deniedCapabilities: inline.manifest.capabilities.filter((c) => denied.has(c)),
        allowedBots: inline.allowedBots ? new Set(inline.allowedBots) : undefined,
        logBuffer,
        toolDrivers: [],
        prompts: [],
        hooks: [],
        pushSenders: [],
        pages: new Map(),
        parts: new Map(),
        eventAborts: new Set(),
      });
    }
  }

  private buildManagedItem(id: string, source: { kind: "dir" | "external"; path: string }, dir: string, cfg?: PluginConfigEntry): ManagedPlugin {
    const logBuffer = new PluginLogBuffer(id, this.opts.logger, () => this.clock.now().toISOString());
    const origin = source.kind === "dir" && existsSync(dir) ? readOrigin(dir) : undefined;
    const base: ManagedPlugin = {
      id,
      name: id,
      version: "-",
      source,
      ...(origin ? { origin } : {}),
      dir,
      status: "failed",
      capabilities: [],
      deniedCapabilities: [],
      allowedBots: cfg?.allowedBots ? new Set(cfg.allowedBots) : undefined,
      toolPolicies: cfg?.toolPolicies,
      toolJudge: cfg?.toolJudge,
      logBuffer,
      toolDrivers: [],
      prompts: [],
      hooks: [],
      pushSenders: [],
      pages: new Map(),
      parts: new Map(),
      eventAborts: new Set(),
    };

    if (cfg?.enabled === false) {
      base.status = "disabled";
      try {
        if (existsSync(dir)) {
          const { manifest } = readManifest(dir);
          base.name = manifest.name;
          base.version = manifest.version;
          base.description = manifest.description;
          const denied = new Set<PluginCapability>(cfg.denyCapabilities ?? []);
          base.capabilities = manifest.capabilities.filter((cap) => !denied.has(cap));
          base.deniedCapabilities = manifest.capabilities.filter((cap) => denied.has(cap));
        }
      } catch {
        // 無効プラグインのマニフェスト不正は記録しない
      }
      return base;
    }

    if (!PLUGIN_ID_RE.test(id) || RESERVED_PLUGIN_IDS.has(id)) {
      base.error = `プラグイン ID '${id}' は使用できません`;
      return base;
    }

    try {
      if (!existsSync(dir)) throw new Error(`プラグインのフォルダが見つかりません: ${dir}`);
      assertNotGroupOrWorldWritable(dir);
      const { manifest, entryPath } = readManifest(dir);
      if (manifest.id !== id) {
        throw new Error(`フォルダ／設定の ID '${id}' とマニフェストの id '${manifest.id}' が一致しません`);
      }
      const denied = new Set<PluginCapability>(cfg?.denyCapabilities ?? []);
      const granted = manifest.capabilities.filter((cap) => !denied.has(cap));
      base.name = manifest.name;
      base.version = manifest.version;
      base.description = manifest.description;
      base.manifest = manifest;
      base.entryPath = entryPath;
      base.capabilities = granted;
      base.deniedCapabilities = manifest.capabilities.filter((cap) => denied.has(cap));
      base.status = "active";
    } catch (e) {
      base.error = e instanceof Error ? e.message : String(e);
      logBuffer.logger().error("manifest validation failed", { error: base.error });
    }
    return base;
  }

  /** Bot のコマンド実行から隠すべきパス一覧 */
  protectedPaths(): string[] {
    return [resolve(this.opts.pluginsDir), resolve(this.opts.configPath), resolve(this.opts.dataDir), ...this.externalPaths];
  }

  /** DB ストアを先に渡せる（setup 中に storage / secrets を使うプラグイン向け） */
  attachStores(stores: Pick<Stores, "pluginKv" | "pluginDedupe" | "secrets">): void {
    this.stores = stores;
  }

  /** 全サービス準備後に Bot / EventHub / ToolService ランタイムを接続する */
  attachRuntime(services: RuntimeServices, stores?: Pick<Stores, "pluginKv" | "pluginDedupe" | "secrets">): void {
    if (stores) this.stores = stores;
    this.runtimeServices = services;
  }

  private usedDriverKinds(excludePluginId?: string): Set<string> {
    const used = new Set<string>(BUILTIN_DRIVER_KINDS);
    for (const item of this.items.values()) {
      if (item.id === excludePluginId) continue;
      if (item.status === "active" || item.status === "degraded") {
        for (const d of item.toolDrivers) used.add(d.kind);
      }
    }
    return used;
  }

  private usedPushKinds(excludePluginId?: string): Set<string> {
    const used = new Set<string>(BUILTIN_PUSH_KINDS);
    for (const item of this.items.values()) {
      if (item.id === excludePluginId) continue;
      if (item.status === "active" || item.status === "degraded") {
        for (const s of item.pushSenders) used.add(s.kind);
      }
    }
    return used;
  }

  /** 単一プラグインを読み込んで setup(ctx) を実行する */
  private async loadSingle(item: ManagedPlugin, bustCache: boolean): Promise<void> {
    if (item.status !== "active" || !item.manifest) return;
    const timeoutMs = this.opts.setupTimeoutMs ?? SETUP_TIMEOUT_MS;
    const logger = item.logBuffer.logger();
    const granted = new Set<PluginCapability>(item.capabilities);
    const usedDriverKinds = this.usedDriverKinds(item.id);
    const usedPushKinds = this.usedPushKinds(item.id);

    const stagedDrivers: ToolDriver[] = [];
    const stagedPrompts: PromptContributor[] = [];
    const stagedHooks: HookProvider[] = [];
    const stagedPush: PushSender[] = [];
    let stagedSettingsSpec: PluginSettingsSpec | undefined;
    let stagedAuthed: PluginAuthedRouter | undefined;
    let stagedPublic: PublicRouteMount | undefined;
    let stagedWs: PluginWebSocketResolver | undefined;
    const stagedPages = new Map<string, PluginPageHandler>();
    const stagedParts = new Map<string, PluginPart>();
    let stagedCard: PluginCardHandler | undefined;
    const pageChanged = (pageId: string) => this.pageChanged(item.id, pageId);

    const requireCap = (cap: PluginCapability) => {
      if (!granted.has(cap)) throw invalid(`プラグイン '${item.id}' は '${cap}' 権限を宣言していません`);
    };

    const settingsReader: PluginSettingsReader = {
      get: async () => this.readSettingsValues(item.id, stagedSettingsSpec ?? item.settingsSpec),
      secret: async (name: string) => {
        const spec = stagedSettingsSpec ?? item.settingsSpec;
        if (!spec?.fields.some((f) => f.type === "secret" && f.name === name)) return undefined;
        return this.stores?.secrets.get(SETTINGS_SECRET_REF(item.id, name));
      },
    };

    const storage = createPluginStorage(item.id, granted, () => this.stores?.pluginKv, this.opts.dataDir, this.clock);
    const secrets = createPluginSecrets(item.id, granted, () => this.stores?.secrets, () => this.stores?.pluginKv, this.clock);
    const bots = createPluginBotsFacade(item.id, granted, item.allowedBots, () => this.runtimeServices, (blocks) => this.expandParts(item.id, blocks));
    const events = createPluginEventsFacade(item.id, granted, () => this.runtimeServices, logger, item.eventAborts);
    const models = createPluginModelsFacade(item.id, granted, () => this.runtimeServices, item.eventAborts);
    const tools = createPluginToolsFacade(item.id, granted, () => this.runtimeServices);
    const owner = `plugin:${item.id}` as const;
    const source = this.opts.uploads;
    const uploads: PluginUploads = {
      get: (id) => {
        const f = source?.get(id, owner);
        return f && { id: f.id, name: f.name, mimeType: f.mimeType, size: f.size, path: f.path };
      },
      remove: (id) => source?.remove(id, owner) ?? false,
    };

    const ctx: PluginContext = {
      pluginId: item.id,
      manifest: Object.freeze({ ...item.manifest }),
      logger,
      helpers: { invalid, notFound, conflict, upstream, externalText, verifyHmacSha256 },
      settings: settingsReader,
      storage,
      secrets,
      uploads,
      registerSettings(spec: PluginSettingsSpec) {
        const names = new Set<string>();
        for (const f of spec.fields) {
          if (!f.name || !/^[A-Za-z0-9._-]+$/.test(f.name)) {
            throw invalid(`設定項目名 '${f.name}' が不正です`);
          }
          if (names.has(f.name)) throw invalid(`設定項目 '${f.name}' が重複しています`);
          names.add(f.name);
        }
        stagedSettingsSpec = spec;
      },
      registerToolDriver(driver: ToolDriver) {
        requireCap("tools");
        if (driver.system) throw invalid(`プラグインから system 道具 '${driver.kind}' は登録できません`);
        if (!isNamespaced(item.id, driver.kind)) {
          throw invalid(`道具の種類 '${driver.kind}' は '${item.id}' または '${item.id}:<名前>' にしてください`);
        }
        if (usedDriverKinds.has(driver.kind) || stagedDrivers.some((d) => d.kind === driver.kind)) {
          throw invalid(`道具の種類 '${driver.kind}' は既に登録されています`);
        }
        stagedDrivers.push(driver);
      },
      registerPromptContributor(contributor: PromptContributor) {
        requireCap("prompts");
        const namespacedId = `${item.id}:${contributor.id}`;
        if (stagedPrompts.some((p) => p.id === namespacedId)) {
          throw invalid(`プロンプト '${contributor.id}' が重複しています`);
        }
        // クラスで書かれていてもメソッドが消えないよう、複製せずに包む
        stagedPrompts.push({ id: namespacedId, contribute: (c) => contributor.contribute(c) });
      },
      registerHookProvider(provider: HookProvider) {
        requireCap("hooks");
        const namespacedId = `${item.id}:${provider.id}`;
        if (stagedHooks.some((h) => h.id === namespacedId)) {
          throw invalid(`フック '${provider.id}' が重複しています`);
        }
        stagedHooks.push({ id: namespacedId, hooks: (c) => provider.hooks(c) });
      },
      registerPushSender(sender: PushSender) {
        requireCap("push");
        if (!isNamespaced(item.id, sender.kind)) {
          throw invalid(`通知先の種類 '${sender.kind}' は '${item.id}' または '${item.id}:<名前>' にしてください`);
        }
        if (usedPushKinds.has(sender.kind) || stagedPush.some((s) => s.kind === sender.kind)) {
          throw invalid(`通知先の種類 '${sender.kind}' は既に登録されています`);
        }
        stagedPush.push(sender);
      },
      registerRoutes(build: (app: PluginAuthedRouter) => void) {
        requireCap("http");
        if (!stagedAuthed) {
          const r = new Hono<{ Variables: PluginAuthVariables; Bindings: Partial<PluginAuthVariables> }>();
          r.use("*", async (c, next) => {
            if (c.env?.user) c.set("user", c.env.user);
            if (c.env?.authVia) c.set("authVia", c.env.authVia);
            await next();
          });
          attachPluginErrorHandler(r, logger);
          stagedAuthed = r as unknown as PluginAuthedRouter;
        }
        build(stagedAuthed);
      },
      registerPublicRoutes(build: (app: PluginPublicRouter) => void, options?: PluginRouteOptions) {
        requireCap("http:public");
        const maxBodyBytes = Math.min(Math.max(1024, options?.maxBodyBytes ?? DEFAULT_PUBLIC_BODY_BYTES), MAX_PUBLIC_BODY_BYTES);
        if (!stagedPublic) {
          const r = new Hono();
          attachPluginErrorHandler(r, logger);
          stagedPublic = { router: r, maxBodyBytes };
        } else if (options?.maxBodyBytes) {
          stagedPublic.maxBodyBytes = maxBodyBytes;
        }
        build(stagedPublic.router);
      },
      registerWebSocketProxy(resolve: PluginWebSocketResolver) {
        requireCap("http");
        if (typeof resolve !== "function") throw invalid("WebSocket 中継には接続先を返す関数を渡してください");
        if (stagedWs) throw invalid("WebSocket 中継は 1 つだけ登録できます");
        stagedWs = resolve;
      },
      registerPage(pageId: string, handler: PluginPageHandler) {
        requireCap("ui");
        if (!handler || typeof handler.render !== "function") throw invalid("部品で作る画面には render() を渡してください");
        const ui = item.manifest?.ui;
        const parts = pageId === SETTINGS_PAGE_ID ? ui?.settingsTab?.kind === "parts" : ui?.pages?.find((p) => p.id === pageId)?.kind === "parts";
        if (!parts) {
          throw invalid(
            pageId === SETTINGS_PAGE_ID ? `マニフェストの ui.settingsTab が kind: "parts" ではありません` : `マニフェストの ui.pages に、kind: "parts" のページ '${pageId}' がありません`,
          );
        }
        if (stagedPages.has(pageId)) throw invalid(`ページ '${pageId}' は既に登録されています`);
        stagedPages.set(pageId, handler);
      },
      registerPart(name: string, render: PluginPartRenderer, options?: PluginPartOptions) {
        requireCap("ui");
        if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) throw invalid(`部品の名前 '${name}' は、英小文字・数字・ハイフンにしてください`);
        if (typeof render !== "function") throw invalid("部品には、並びを返す関数を渡してください");
        if (stagedParts.has(name)) throw invalid(`部品 '${name}' は既に登録されています`);
        stagedParts.set(name, { render, shared: options?.shared === true });
      },
      registerCardHandler(handler: PluginCardHandler) {
        requireCap("ui");
        if (typeof handler !== "function") throw invalid("カードの処理には関数を渡してください");
        if (stagedCard) throw invalid("カードの処理は 1 つだけ登録できます");
        stagedCard = handler;
      },
      pageChanged,
    };

    try {
      let plugin = item.plugin;
      if (!plugin) {
        if (!item.entryPath || !item.dir) throw new Error("entryPath がありません");
        ensureSdkShim(this.opts.pluginsDir);
        let entryPath = item.entryPath;
        if (bustCache) {
          // ESM は同じ URL を 1 度しか読まない。中のファイルまで新しくするため、別の場所に複製して読む
          item.runtimeDir = snapshotPluginDir(this.opts.pluginsDir, item.id, item.dir, ++this.loadGen);
          entryPath = join(item.runtimeDir, relative(realpathSync(item.dir), item.entryPath));
        }
        const mod = (await withTimeout(import(pathToFileURL(entryPath).href), timeoutMs, `プラグイン '${item.id}' の読み込み`)) as { default?: KarakuriPlugin };
        const def = mod?.default;
        if (!def || typeof def.setup !== "function") {
          throw new Error("default export に setup() を持つプラグイン定義を返してください");
        }
        plugin = def;
        item.plugin = plugin;
      }

      await withTimeout(Promise.resolve(plugin.setup(ctx)), timeoutMs, `プラグイン '${item.id}' の setup`);

      item.settingsSpec = stagedSettingsSpec;
      item.settingsReader = settingsReader;
      item.toolDrivers = stagedDrivers;
      item.prompts = stagedPrompts;
      item.hooks = stagedHooks;
      item.pushSenders = stagedPush;
      item.authedRouter = stagedAuthed;
      item.publicRoute = stagedPublic;
      item.wsProxy = stagedWs;
      item.pages = stagedPages;
      item.parts = stagedParts;
      item.cardHandler = stagedCard;
      item.runtime = {
        pluginId: item.id,
        manifest: Object.freeze({ ...item.manifest }),
        logger,
        settings: settingsReader,
        storage,
        secrets,
        uploads,
        bots,
        events,
        models,
        tools,
        pageChanged,
      };
      logger.info("plugin loaded", {
        tools: stagedDrivers.map((d) => d.kind),
        prompts: stagedPrompts.length,
        hooks: stagedHooks.length,
        push: stagedPush.map((s) => s.kind),
        http: !!stagedAuthed,
        httpPublic: !!stagedPublic,
        websocket: !!stagedWs,
        pages: [...stagedPages.keys()],
      });
    } catch (e) {
      item.status = "failed";
      item.error = e instanceof Error ? e.message : String(e);
      item.settingsSpec = undefined;
      item.settingsReader = undefined;
      item.toolDrivers = [];
      item.prompts = [];
      item.hooks = [];
      item.pushSenders = [];
      item.authedRouter = undefined;
      item.publicRoute = undefined;
      item.wsProxy = undefined;
      item.pages = new Map();
    item.parts = new Map();
    item.cardHandler = undefined;
      if (item.runtimeDir) rmSync(item.runtimeDir, { recursive: true, force: true });
      item.runtimeDir = undefined;
      logger.error("plugin setup failed", { error: item.error });
    }
  }

  private async startSingle(item: ManagedPlugin): Promise<void> {
    if (item.status !== "active") return;
    if (item.settingsSpec?.onChange) {
      try {
        const vals = await this.readSettingsValues(item.id, item.settingsSpec);
        await withTimeout(Promise.resolve(item.settingsSpec.onChange(vals)), SETTINGS_CHANGE_TIMEOUT_MS, `プラグイン '${item.id}' の設定の反映`);
      } catch (e) {
        item.logBuffer.logger().warn("plugin settings init failed", { error: String(e) });
      }
    }
    for (const d of item.toolDrivers) {
      await this.runtimeServices?.tools?.ensurePluginProvider(d).catch((e) => item.logBuffer.logger().warn("ensure plugin provider failed", { kind: d.kind, error: String(e) }));
    }
    if (!item.plugin?.start || !item.runtime) return;
    const timeoutMs = this.opts.startTimeoutMs ?? START_TIMEOUT_MS;
    const logger = item.logBuffer.logger();
    try {
      await withTimeout(Promise.resolve(item.plugin.start(item.runtime)), timeoutMs, `プラグイン '${item.id}' の start`);
    } catch (e) {
      item.status = "degraded";
      item.error = e instanceof Error ? e.message : String(e);
      logger.error("plugin start failed", { error: item.error });
    }
  }

  private async stopSingle(item: ManagedPlugin): Promise<void> {
    this.runtimeServices?.pluginTools?.stop(item.id);
    for (const ac of item.eventAborts) ac.abort();
    item.eventAborts.clear();
    for (const d of item.toolDrivers) {
      await Promise.resolve(this.runtimeServices?.tools?.unregisterDriver(d.kind)).catch((e) =>
        item.logBuffer.logger().warn("unregister tool driver failed", { kind: d.kind, error: String(e) }),
      );
    }
    if ((item.status === "active" || item.status === "degraded") && item.plugin?.stop) {
      const logger = item.logBuffer.logger();
      const plugin = item.plugin;
      try {
        await withTimeout(Promise.resolve().then(() => plugin.stop?.()), this.opts.stopTimeoutMs ?? STOP_TIMEOUT_MS, `プラグイン '${item.id}' の stop`);
      } catch (e) {
        logger.warn("plugin stop failed", { error: String(e) });
      }
    }
    item.settingsSpec = undefined;
    item.settingsReader = undefined;
    item.toolDrivers = [];
    item.prompts = [];
    item.hooks = [];
    item.pushSenders = [];
    item.authedRouter = undefined;
    item.publicRoute = undefined;
    item.wsProxy = undefined;
    item.pages = new Map();
    item.parts = new Map();
    item.cardHandler = undefined;
    if (!item.inline) item.plugin = undefined;
    if (item.runtimeDir) rmSync(item.runtimeDir, { recursive: true, force: true });
    item.runtimeDir = undefined;
  }

  /** 有効なプラグインを読み込み、setup(ctx) を実行して拡張を収集する */
  async load(): Promise<void> {
    this.discover();
    for (const item of this.items.values()) {
      await this.loadSingle(item, false);
    }
  }

  /** 全サービス準備後にプラグインの start() を順に呼ぶ */
  async startAll(): Promise<void> {
    this.started = true;
    await this.stores?.pluginDedupe?.purge(this.clock.now().toISOString()).catch((e) => this.opts.logger.warn("plugin dedupe purge failed", { error: String(e) }));
    for (const item of this.items.values()) {
      await this.startSingle(item);
    }
  }

  /** サーバー終了時に全プラグインのイベント購読と stop() を片付ける */
  async stopAll(): Promise<void> {
    const tasks: Promise<void>[] = [];
    for (const item of this.items.values()) {
      for (const ac of item.eventAborts) ac.abort();
      item.eventAborts.clear();
      if ((item.status === "active" || item.status === "degraded") && item.plugin?.stop) {
        const logger = item.logBuffer.logger();
        const plugin = item.plugin;
        tasks.push(
          // stop() が同期で投げても、ほかのプラグインの片付けを止めない
          Promise.resolve()
            .then(() => plugin.stop?.())
            .catch((e) => {
            logger.warn("plugin stop failed", { error: String(e) });
          }),
        );
      }
    }
    if (!tasks.length) return;
    const timeoutMs = this.opts.stopTimeoutMs ?? STOP_TIMEOUT_MS;
    await Promise.race([
      Promise.allSettled(tasks),
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs).unref()),
    ]);
  }

  // ── ライブ管理（Web / API からの導入・設定変更・更新・削除） ──

  private loadEditableConfig(): PluginsConfigFile {
    const { config, error } = readPluginsConfig(this.opts.configPath);
    if (error) throw invalid(`現在の plugins.json にエラーがあるため変更できません: ${error}`);
    return config;
  }

  private saveConfig(config: PluginsConfigFile): void {
    mkdirSync(dirname(this.opts.configPath), { recursive: true, mode: 0o700 });
    writeFileSync(this.opts.configPath, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
    chmodSync(this.opts.configPath, 0o600);
    this.configError = undefined;
  }

  private stageOptions(): StageOptions {
    return {
      pluginsDir: this.opts.pluginsDir,
      logger: this.opts.logger,
      now: () => this.clock.now().toISOString(),
      cloneFn: this.opts.cloneFn,
      installDepsFn: this.opts.installDepsFn,
    };
  }

  /** 読み込み・道具の登録・起動まで行う */
  private async bringUp(id: string, source: ManagedPlugin["source"], dir: string, cfg: PluginConfigEntry | undefined): Promise<ManagedPlugin> {
    const next = this.buildManagedItem(id, source, dir, cfg);
    this.items.set(id, next);
    await this.loadSingle(next, true);
    if (next.status === "active" || next.status === "degraded") {
      for (const d of next.toolDrivers) this.runtimeServices?.tools?.registerDriver(d);
    }
    if (this.started) await this.startSingle(next);
    return next;
  }

  /**
   * 取得・検証済みのプラグインを pluginsDir/<id> に置き、その場で動かす。
   * 前の版があれば先に止めて退避し、新しい版が読み込めなければ前の版に戻す
   */
  private async activateStaged(staged: StagedPlugin, replace: boolean): Promise<PluginInfoWithUi> {
    const id = staged.manifest.id;
    const prev = this.items.get(id);
    const targetDir = join(this.opts.pluginsDir, id);
    if (!replace && (prev || existsSync(targetDir))) {
      discardStage(staged);
      throw conflict(`プラグイン '${id}' は既に導入されています。上書きする場合は replace を指定してください`);
    }
    let cfgFile: PluginsConfigFile;
    try {
      cfgFile = this.loadEditableConfig();
    } catch (e) {
      discardStage(staged);
      throw e;
    }
    const prevCfg = cfgFile.plugins[id];

    if (prev) await this.stopSingle(prev);
    let placed: { targetDir: string; backupDir?: string };
    try {
      placed = placeStaged(staged, this.opts.pluginsDir);
    } catch (e) {
      discardStage(staged);
      if (prev) await this.bringUp(id, prev.source, prev.dir ?? prev.source.path, prevCfg);
      throw e;
    }

    // 外部パス参照や無効の設定があった場合は解除し、pluginsDir/<id> の実体に切り替える
    let nextCfg = prevCfg;
    if (prevCfg?.path || prevCfg?.enabled === false) {
      const { path: _drop, ...rest } = prevCfg;
      nextCfg = { ...rest, enabled: true };
      cfgFile.plugins[id] = nextCfg;
      this.saveConfig(cfgFile);
    }

    const next = await this.bringUp(id, { kind: "dir", path: targetDir }, targetDir, nextCfg);
    if (next.status === "failed" && placed.backupDir && prev) {
      const error = next.error ?? "読み込みに失敗しました";
      await this.stopSingle(next);
      restoreBackup(targetDir, placed.backupDir);
      if (nextCfg !== prevCfg) {
        if (prevCfg) cfgFile.plugins[id] = prevCfg;
        else delete cfgFile.plugins[id];
        this.saveConfig(cfgFile);
      }
      await this.bringUp(id, prev.source, prev.dir ?? prev.source.path, prevCfg);
      throw invalid(`新しい版を読み込めなかったので、前の版に戻しました: ${error}`);
    }
    if (placed.backupDir) discardBackup(placed.backupDir);
    return this.toInfo(next);
  }

  private async readSettingsValues(pluginId: string, spec: PluginSettingsSpec | undefined): Promise<Record<string, unknown>> {
    const defaults: Record<string, unknown> = {};
    for (const f of spec?.fields ?? []) {
      if (f.type !== "secret" && f.defaultValue !== undefined) defaults[f.name] = f.defaultValue;
    }
    const saved = await this.stores?.pluginKv?.get(SETTINGS_KV_NS(pluginId), SETTINGS_KV_KEY);
    const stored = saved?.value && typeof saved.value === "object" && !Array.isArray(saved.value) ? (saved.value as Record<string, unknown>) : {};
    return { ...defaults, ...stored };
  }

  private async readSettingsView(item: ManagedPlugin): Promise<PluginSettingsView | undefined> {
    const spec = item.settingsSpec;
    if (!spec || (item.status !== "active" && item.status !== "degraded")) return undefined;
    const values = await this.readSettingsValues(item.id, spec);
    const secrets: string[] = [];
    for (const f of spec.fields) {
      if (f.type === "secret" && (await this.stores?.secrets.has(SETTINGS_SECRET_REF(item.id, f.name)))) {
        secrets.push(f.name);
      }
    }
    return { fields: spec.fields, values, secrets };
  }

  /** プラグイン自身の設定値・秘密を保存し、関連する道具の一覧も更新する */
  async updateSettings(
    id: string,
    input: { values?: Record<string, unknown>; secrets?: Record<string, string | null> },
  ): Promise<{ plugin: PluginInfoWithUi; refreshErrors: string[] }> {
    return this.lock.run("manage", async () => {
      const cur = this.items.get(id);
      if (!cur) throw notFound("プラグイン", id);
      if (!cur.settingsSpec) throw invalid(`プラグイン '${id}' には設定項目がありません`);

      const spec = cur.settingsSpec;
      const secretFieldNames = new Set(spec.fields.filter((f) => f.type === "secret").map((f) => f.name));
      const normalFieldNames = new Set(spec.fields.filter((f) => f.type !== "secret").map((f) => f.name));

      const currentValues = await this.readSettingsValues(id, spec);
      let nextValues = currentValues;

      if (input.values !== undefined) {
        const merged: Record<string, unknown> = { ...currentValues };
        for (const [k, v] of Object.entries(input.values)) {
          if (!normalFieldNames.has(k)) continue;
          merged[k] = v;
        }
        nextValues = spec.parse ? spec.parse(merged) : merged;
        if (!this.stores?.pluginKv) throw invalid("設定の保存先が利用できません");
        await this.stores.pluginKv.set(SETTINGS_KV_NS(id), SETTINGS_KV_KEY, nextValues, this.clock.now().toISOString());
      }

      if (input.secrets !== undefined) {
        if (!this.stores?.secrets) throw invalid("秘密の保存先が利用できません");
        for (const [name, val] of Object.entries(input.secrets)) {
          if (!secretFieldNames.has(name)) throw invalid(`'${name}' という秘密の設定項目はありません`);
          const ref = SETTINGS_SECRET_REF(id, name);
          if (val === null) await this.stores.secrets.delete(ref);
          else if (val.length > 0) await this.stores.secrets.set(ref, val);
        }
      }

      if (spec.onChange) await withTimeout(Promise.resolve(spec.onChange(nextValues)), SETTINGS_CHANGE_TIMEOUT_MS, `プラグイン '${id}' の設定の反映`);

      const refreshErrors: string[] = [];
      if (this.runtimeServices?.tools) {
        for (const d of cur.toolDrivers) {
          await this.runtimeServices.tools.ensurePluginProvider(d);
          const r = await this.runtimeServices.tools.refreshByKind(d.kind);
          refreshErrors.push(...r.errors);
        }
      }

      return { plugin: await this.toInfo(cur), refreshErrors };
    });
  }

  /** ZIP バイト列からプラグインを展開・検証し、即座に稼働させる */
  async installFromZip(zipBytes: Uint8Array, opts: { filename?: string; replace?: boolean } = {}): Promise<PluginInfoWithUi> {
    return this.lock.run("manage", async () => {
      const staged = await stageZip(zipBytes, opts.filename, this.stageOptions());
      return this.activateStaged(staged, !!opts.replace);
    });
  }

  /** Git リポジトリからプラグインをクローン・検証し、即座に稼働させる */
  async installFromGit(input: { gitUrl: string; ref?: string; path?: string; replace?: boolean }): Promise<PluginInfoWithUi> {
    return this.lock.run("manage", async () => {
      const staged = await stageGit(input.gitUrl, input.ref, this.stageOptions(), undefined, input.path);
      return this.activateStaged(staged, !!input.replace);
    });
  }

  /** Git 導入済みプラグインを最新に更新してライブ再読込する */
  async updateFromGit(id: string): Promise<PluginInfoWithUi> {
    return this.lock.run("manage", async () => {
      const cur = this.items.get(id);
      if (!cur) throw notFound("プラグイン", id);
      if (cur.source.kind !== "dir" || cur.origin?.kind !== "git" || !cur.origin.url) {
        throw invalid(`プラグイン '${id}' は Git から導入されたものではないため更新できません`);
      }
      const staged = await stageGit(cur.origin.url, cur.origin.ref, this.stageOptions(), id, cur.origin.path);
      return this.activateStaged(staged, true);
    });
  }

  /** 有効/無効・権限制限・許可 Bot を更新してライブ反映する */
  async updateConfig(
    id: string,
    patch: { enabled?: boolean; denyCapabilities?: PluginCapability[]; allowedBots?: string[]; toolPolicies?: Record<string, ToolPolicy>; toolJudge?: { modelId?: string; guide?: string } },
  ): Promise<PluginInfoWithUi> {
    return this.lock.run("manage", async () => {
      const cur = this.items.get(id);
      if (!cur) throw notFound("プラグイン", id);

      const cfgFile = this.loadEditableConfig();
      const prevCfg: PluginConfigEntry = cfgFile.plugins[id] ?? (cur.source.kind === "external" ? { path: cur.source.path } : {});
      const nextCfg: PluginConfigEntry = {
        ...prevCfg,
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
        ...(patch.denyCapabilities !== undefined ? { denyCapabilities: [...new Set(patch.denyCapabilities)] } : {}),
        ...(patch.allowedBots !== undefined ? { allowedBots: [...new Set(patch.allowedBots)] } : {}),
        ...(patch.toolPolicies !== undefined ? { toolPolicies: patch.toolPolicies } : {}),
        ...(patch.toolJudge !== undefined ? { toolJudge: patch.toolJudge } : {}),
      };
      cfgFile.plugins[id] = nextCfg;
      this.saveConfig(cfgFile);
      // 呼ばれるたびに読み直すので、待っている呼び出しを消さないよう、読み込み直さない
      cur.toolPolicies = nextCfg.toolPolicies;
      cur.toolJudge = nextCfg.toolJudge;
      if (patch.enabled === undefined && patch.denyCapabilities === undefined && patch.allowedBots === undefined) return this.toInfo(cur);

      await this.stopSingle(cur);

      if (cur.inline && cur.manifest) {
        const denied = new Set<PluginCapability>(nextCfg.denyCapabilities ?? []);
        cur.deniedCapabilities = cur.manifest.capabilities.filter((c) => denied.has(c));
        cur.capabilities = cur.manifest.capabilities.filter((c) => !denied.has(c));
        cur.allowedBots = nextCfg.allowedBots ? new Set(nextCfg.allowedBots) : undefined;
        cur.error = undefined;
        cur.status = nextCfg.enabled === false ? "disabled" : "active";
        if (cur.status === "active") {
          await this.loadSingle(cur, false);
          for (const d of cur.toolDrivers) this.runtimeServices?.tools?.registerDriver(d);
          if (this.started) await this.startSingle(cur);
        }
        return this.toInfo(cur);
      }

      return this.toInfo(await this.bringUp(id, cur.source, cur.dir ?? cur.source.path, nextCfg));
    });
  }

  /** 道具を呼ぶときの設定。止まっているか、権限がなければ undefined */
  toolAccess(id: string): PluginToolAccess | undefined {
    const i = this.items.get(id);
    if (!i || (i.status !== "active" && i.status !== "degraded") || !i.capabilities.includes("tools:call")) return undefined;
    return { name: i.name, policies: i.toolPolicies ?? {}, ...(i.toolJudge ? { judge: i.toolJudge } : {}), allowedBots: i.allowedBots ?? new Set() };
  }

  /** 承認のカードで「今後も」を選んだ */
  async rememberTool(id: string, tool: string, action: "allow" | "deny"): Promise<void> {
    const cur = this.items.get(id);
    if (!cur) throw notFound("プラグイン", id);
    await this.updateConfig(id, { toolPolicies: { ...cur.toolPolicies, [tool]: pluginPolicyAfter(cur.toolPolicies?.[tool], action) } });
  }

  /** プラグインを停止してアンインストールする（dir 配置なら実体も削除、外部パス参照なら設定のみ解除） */
  async uninstall(id: string): Promise<void> {
    return this.lock.run("manage", async () => {
      const cur = this.items.get(id);
      if (!cur) throw notFound("プラグイン", id);

      const prevSpec = cur.settingsSpec;
      await this.stopSingle(cur);

      if (this.stores?.secrets && prevSpec) {
        for (const f of prevSpec.fields) {
          if (f.type === "secret") await this.stores.secrets.delete(SETTINGS_SECRET_REF(id, f.name));
        }
      }
      await this.stores?.pluginKv?.delete(SETTINGS_KV_NS(id), SETTINGS_KV_KEY);
      // 同じ ID で別のプラグインを入れたときに、前のデータや秘密を引き継がないよう消す
      const kv = this.stores?.pluginKv;
      if (kv) {
        for (const name of await pluginSecretNames(kv, id)) await this.stores?.secrets.delete(pluginSecretRef(id, name));
        await kv.delete(PLUGIN_SECRET_INDEX_NS(id), "names");
        for (const e of await kv.list(id)) await kv.delete(id, e.key);
      }
      rmSync(join(this.opts.dataDir, id), { recursive: true, force: true });

      if (cur.source.kind === "dir" && !cur.inline && cur.dir) {
        const target = resolveInsideDir(this.opts.pluginsDir, id);
        if (existsSync(target)) rmSync(target, { recursive: true, force: true });
      }
      if (cur.source.kind === "external") {
        this.externalPaths.delete(resolve(cur.source.path));
      }

      if (existsSync(this.opts.configPath)) {
        const cfgFile = this.loadEditableConfig();
        if (Object.hasOwn(cfgFile.plugins, id)) {
          delete cfgFile.plugins[id];
          this.saveConfig(cfgFile);
        }
      }
      this.items.delete(id);
    });
  }

  // ── 収集済み拡張 ──────────────────────────────────────────

  toolDrivers(): ToolDriver[] {
    return [...this.items.values()].filter((i) => i.status === "active" || i.status === "degraded").flatMap((i) => i.toolDrivers);
  }

  promptContributors(): PromptContributor[] {
    return [...this.items.values()].filter((i) => i.status === "active" || i.status === "degraded").flatMap((i) => i.prompts);
  }

  hookProviders(): HookProvider[] {
    return [...this.items.values()].filter((i) => i.status === "active" || i.status === "degraded").flatMap((i) => i.hooks);
  }

  pushSenders(): PushSender[] {
    return [...this.items.values()].filter((i) => i.status === "active" || i.status === "degraded").flatMap((i) => i.pushSenders);
  }

  authedRouter(pluginId: string): PluginAuthedRouter | undefined {
    const item = this.items.get(pluginId);
    if (!item || (item.status !== "active" && item.status !== "degraded")) return undefined;
    return item.authedRouter;
  }

  authedRouters(): [string, PluginAuthedRouter][] {
    return [...this.items.values()]
      .filter((i): i is ManagedPlugin & { authedRouter: PluginAuthedRouter } => (i.status === "active" || i.status === "degraded") && !!i.authedRouter)
      .map((i) => [i.id, i.authedRouter]);
  }

  publicRoute(pluginId: string): PublicRouteMount | undefined {
    const item = this.items.get(pluginId);
    if (!item || (item.status !== "active" && item.status !== "degraded")) return undefined;
    return item.publicRoute;
  }

  /** WebSocket 中継の接続先を決める関数。有効なプラグインのものだけ返す */
  wsProxy(pluginId: string): PluginWebSocketResolver | undefined {
    const item = this.items.get(pluginId);
    if (!item || (item.status !== "active" && item.status !== "degraded")) return undefined;
    return item.wsProxy;
  }

  /** 部品で作る画面の処理。有効なプラグインのものだけ返す */
  private pageHandler(pluginId: string, pageId: string): { item: ManagedPlugin; handler: PluginPageHandler } {
    const item = this.items.get(pluginId);
    const handler = item && (item.status === "active" || item.status === "degraded") && item.capabilities.includes("ui") ? item.pages.get(pageId) : undefined;
    if (!item || !handler) throw notFound("plugin page", `${pluginId}/${pageId}`);
    return { item, handler };
  }

  /** プラグインの処理を呼び、返した画面をそろえる。プラグインのエラーは、ふつうのエラーにする */
  private async callPage(item: ManagedPlugin, label: string, fn: () => unknown): Promise<UiActionResult> {
    try {
      const raw = await withTimeout(Promise.resolve().then(fn), PAGE_TIMEOUT_MS, `プラグイン '${item.id}' の画面`);
      return sanitizeUiPage(isObj(raw) ? { ...raw, blocks: await this.expandParts(item.id, raw.blocks) } : raw);
    } catch (e) {
      item.logBuffer.logger().warn(`page ${label} failed`, { error: String(e) });
      if (e instanceof KarakuriError) throw e;
      throw upstream(`プラグインの画面でエラーが起きました: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** 登録した部品を、本体の部品に直す。使えないものは fallback の文字にする */
  private async expandParts(pluginId: string, blocks: unknown, depth = 0, budget = { left: MAX_PARTS }): Promise<unknown> {
    if (!Array.isArray(blocks)) return blocks;
    const out: unknown[] = [];
    for (const b of blocks.slice(0, PARTS_LIMITS.blocks)) {
      if (!isObj(b)) continue;
      if (b.type === "card") {
        // 入れ子が深すぎるものは、この後でそろえるときに捨てられる
        if (depth <= PARTS_LIMITS.depth) out.push({ ...b, blocks: await this.expandParts(pluginId, b.blocks, depth + 1, budget) });
        continue;
      }
      if (b.type !== "part") {
        out.push(b);
        continue;
      }
      const full = String(b.name).includes("/") ? String(b.name) : `${pluginId}/${String(b.name)}`;
      const [owner, name] = full.split("/", 2) as [string, string];
      const item = this.items.get(owner);
      const part = item && (item.status === "active" || item.status === "degraded") && item.capabilities.includes("ui") ? item.parts.get(name) : undefined;
      try {
        if (!item || !part || (owner !== pluginId && !part.shared)) throw new Error("この部品は使えません");
        if (depth > PARTS_LIMITS.depth || budget.left-- <= 0) throw new Error("部品の入れ子が深いか、数が多すぎます");
        const made = await withTimeout(Promise.resolve().then(() => part.render(b.data)), PAGE_TIMEOUT_MS, `部品 '${full}'`);
        if (!Array.isArray(made)) throw new Error("部品は並び（配列）で返してください");
        // 部品の中の短い名前は、部品を登録したプラグインのもの
        out.push(...((await this.expandParts(owner, made, depth + 1, budget)) as unknown[]));
      } catch (e) {
        this.items.get(pluginId)?.logBuffer.logger().warn("part failed", { part: full, error: String(e) });
        if (typeof b.fallback === "string" && b.fallback) out.push({ type: "text", text: b.fallback });
      }
    }
    return out;
  }

  /** 会話のカードが押された。プラグインに渡す */
  async cardAction(pluginId: string, req: PluginCardAction): Promise<Pick<UiActionResult, "toast">> {
    const item = this.items.get(pluginId);
    const handler = item && (item.status === "active" || item.status === "degraded") && item.capabilities.includes("ui") ? item.cardHandler : undefined;
    if (!item || !handler) throw invalid("このカードを受け付けるプラグインが動いていません");
    const { toast } = await this.callPage(item, "card", async () => ({ blocks: [], ...((await handler(req)) ?? {}) }));
    return toast ? { toast } : {};
  }

  /** 部品で作る画面を作る */
  async renderPage(pluginId: string, pageId: string): Promise<UiActionResult> {
    const { item, handler } = this.pageHandler(pluginId, pageId);
    return this.callPage(item, "render", () => handler.render());
  }

  /** 部品で作る画面への操作。何も返さなければ render() を呼び直す */
  async pageAction(pluginId: string, pageId: string, req: UiActionRequest): Promise<UiActionResult> {
    const { item, handler } = this.pageHandler(pluginId, pageId);
    if (!handler.action) throw invalid("この画面は操作を受け付けません");
    return this.callPage(item, "action", async () => (await handler.action!(req)) ?? (await handler.render()));
  }

  /** 開いている画面に、読み直しを知らせる */
  pageChanged(pluginId: string, pageId: string): void {
    this.runtimeServices?.hub.publish({ event: { type: "plugin.page.changed", pluginId, pageId } });
  }

  publicRoutes(): [string, PublicRouteMount][] {
    return [...this.items.values()]
      .filter((i): i is ManagedPlugin & { publicRoute: PublicRouteMount } => (i.status === "active" || i.status === "degraded") && !!i.publicRoute)
      .map((i) => [i.id, i.publicRoute]);
  }

  /** プラグイン UI の静的アセットを読む */
  uiAsset(pluginId: string, relPath: string): PluginUiAsset | undefined {
    const item = this.items.get(pluginId);
    if (!item || (item.status !== "active" && item.status !== "degraded")) return undefined;
    if (!item.capabilities.includes("ui") || !item.dir || !item.manifest?.ui) return undefined;
    let filePath: string;
    try {
      filePath = resolveInsideDir(item.dir, relPath, { mustExist: true });
    } catch {
      return undefined;
    }
    try {
      if (!statSync(filePath).isFile()) return undefined;
      const data = readFileSync(filePath);
      const ext = extname(filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
      const domains = item.manifest.ui.connectDomains ?? [];
      const connect = domains.length ? domains.join(" ") : "'none'";
      const csp = `default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src ${connect}; frame-ancestors 'self'; sandbox allow-scripts allow-forms`;
      return { data, contentType, csp, isHtml: ext === ".html" || ext === ".htm" };
    } catch {
      return undefined;
    }
  }

  private async toInfo(i: ManagedPlugin): Promise<PluginInfoWithUi> {
    const hasUi = (i.status === "active" || i.status === "degraded") && i.capabilities.includes("ui") && !!i.manifest?.ui;
    const ui = hasUi
      ? {
          pages: (i.manifest!.ui!.pages ?? []).map(({ id, label, icon, kind, placement }) => ({ id, label, ...(icon ? { icon } : {}), ...(kind === "parts" ? { kind } : {}), placement })),
          ...(i.manifest!.ui!.settingsTab
            ? { settingsTab: { label: i.manifest!.ui!.settingsTab.label, ...(i.manifest!.ui!.settingsTab.kind === "parts" ? { kind: "parts" as const } : {}) } }
            : {}),
        }
      : undefined;
    const uiEntries = hasUi
      ? {
          pages: Object.fromEntries((i.manifest!.ui!.pages ?? []).flatMap((p) => (p.entry ? [[p.id, normalizeUiRelPath(p.entry)]] : []))),
          ...(i.manifest!.ui!.settingsTab?.entry ? { settingsTab: normalizeUiRelPath(i.manifest!.ui!.settingsTab.entry) } : {}),
        }
      : undefined;
    const settings = await this.readSettingsView(i);
    return {
      id: i.id,
      name: i.name,
      version: i.version,
      ...(i.description ? { description: i.description } : {}),
      source: i.source,
      ...(i.origin ? { origin: i.origin } : {}),
      status: i.status,
      ...(i.error ? { error: i.error } : {}),
      capabilities: i.capabilities,
      deniedCapabilities: i.deniedCapabilities,
      ...(i.allowedBots ? { allowedBots: [...i.allowedBots] } : {}),
      ...(i.toolPolicies ? { toolPolicies: i.toolPolicies } : {}),
      ...(i.toolJudge ? { toolJudge: i.toolJudge } : {}),
      registered: {
        toolDrivers: i.toolDrivers.map((d) => d.kind),
        prompts: i.prompts.map((p) => p.id),
        hooks: i.hooks.map((h) => h.id),
        pushSenders: i.pushSenders.map((s) => s.kind),
        http: !!i.authedRouter,
        httpPublic: !!i.publicRoute,
        websocket: !!i.wsProxy,
      },
      ...(ui ? { ui } : {}),
      ...(uiEntries ? { uiEntries } : {}),
      ...(settings ? { settings } : {}),
    };
  }

  /** 画面・API 用の一覧 */
  async list(): Promise<{ plugins: PluginInfoWithUi[]; configError?: string; pluginsDir: string; configPath: string }> {
    const plugins = await Promise.all([...this.items.values()].sort((a, b) => a.id.localeCompare(b.id)).map((i) => this.toInfo(i)));
    return {
      plugins,
      ...(this.configError ? { configError: this.configError } : {}),
      pluginsDir: this.opts.pluginsDir,
      configPath: this.opts.configPath,
    };
  }

  logs(pluginId: string): PluginLogLine[] | undefined {
    return this.items.get(pluginId)?.logBuffer.list();
  }
}
