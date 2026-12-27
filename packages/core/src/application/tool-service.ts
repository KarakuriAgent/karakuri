import { createHash } from "node:crypto";
import { conflict, invalid, notFound } from "../domain/errors.js";
import type { ToolProviderInput, ToolProviderUpdate } from "../domain/schemas.js";
import type { AgentProfile, RememberChange, RememberOption, RunOrigin, ToolBinding, ToolDefinition, ToolFile, ToolJob, ToolLogLine, ToolPrompt, ToolPromptResult, ToolProviderConfig, ToolProviderView } from "../domain/types.js";
import type { Clock, Logger, RemoteSkill, ScriptResult, SharedAccess, SkillAccess, Stores, ToolAssessment, ToolDriver, ToolContext, ToolProviderRuntime, ToolResult, ToolSpec, WatchEvents } from "../ports/index.js";
import { KeyedLock } from "../util/keyed-lock.js";
import { estimateTokens } from "./context-window.js";
import type { RemoteTaskService } from "./remote-task-service.js";

const DEFAULT_DISCOVER_TIMEOUT_MS = 15_000;
const MAX_NAME = 64;
const APP_CALL_TIMEOUT_MS = 120_000;

export const agentSecretRef = (agentId: string, name: string) => `agent:${agentId}:env:${name}`;
export const toolSecretRef = (providerId: string, name: string) => `tool:${providerId}:${name}`;

/**
 * モデルに見せる名前。英数字と _ - の 64 文字までに収める。
 * 会話に過去の呼び出しが残るので、ほかに何を選んでいるかでは変えない。
 */
export function toolCallName(providerId: string, tool: string, multiple: boolean): string {
  const raw = multiple ? `${providerId}__${tool}` : tool;
  const safe = raw.replace(/[^A-Za-z0-9_-]/g, "_");
  if (safe === raw && raw.length <= MAX_NAME) return raw;
  const hash = createHash("sha256").update(raw).digest("hex").slice(0, 8);
  return `${safe.slice(0, MAX_NAME - hash.length - 1)}_${hash}`;
}

export interface ToolServiceDeps {
  stores: Stores;
  drivers: ToolDriver[];
  clock: Clock;
  logger: Logger;
  /** Bot が選んだスキルのために、道具に足すもの */
  skills?: { access(agent: AgentProfile): Promise<SkillAccess | undefined> };
  /** その Bot が触れる共有のフォルダ */
  shares?: { access(agent: AgentProfile): Promise<SharedAccess | undefined> };
  /** 続きを裏で待つもの */
  tasks?: Pick<RemoteTaskService, "add" | "check" | "jobs" | "get" | "cancel">;
  changed?: { provider(id: string): Promise<void>; agent(id: string): Promise<void>; tools(providerId: string): void };
  /** 今の実行のきっかけ。道具に origin として渡す */
  origin?(agentId: string, sessionId: string): Promise<RunOrigin | undefined>;
}

/** 項目の順番によらない文字列 */
const canonical = (v: unknown): string =>
  JSON.stringify(v, (_, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));

/** Bot の設定・会話・記録がないと動かない道具か */
const agentOnly = (d: ToolDriver, tool: string): boolean => !!d.binding || !!d.needsAgent || tool === d.tasks?.tool;

export interface PluginToolEntry {
  provider: ToolProviderConfig;
  def: ToolDefinition;
  /** モデルに見せる名前。どの提供元でも重ならない */
  name: string;
  unavailable?: string;
}

/**
 * 取り直した一覧を、今のものに重ねる。道具の定義は会話より前に置かれ、1 文字でも変わるとキャッシュが消える。
 * 中身が同じなら前のものをそのまま使い、keep なら、変わったもの・なくなったものも前のまま残して名前だけを返す。
 */
export function mergeTools(cur: ToolDefinition[], found: ToolDefinition[], keep: boolean): { tools: ToolDefinition[]; changed: string[] } {
  const old = new Map(cur.map((t) => [t.name, t]));
  const names = new Set(found.map((t) => t.name));
  const changed: string[] = [];
  const tools = found.map((t) => {
    const o = old.get(t.name);
    if (!o) return t;
    if (canonical(o) === canonical(t)) return o;
    if (!keep) return t;
    changed.push(t.name);
    return o;
  });
  const gone = keep ? cur.filter((t) => !names.has(t.name)) : [];
  return { tools: [...tools, ...gone], changed: [...changed, ...gone.map((t) => t.name)] };
}

/** Bot に見せる道具か */
export const isExposed = (p: Pick<ToolProviderConfig, "expose">, tool: string) => !p.expose || p.expose.includes(tool);

/** 道具の提供元の管理と、Bot に渡す道具の組み立て */
export class ToolService {
  private readonly drivers: Map<string, ToolDriver>;
  private readonly lock = new KeyedLock();
  /** 設定を変えるたびに進める。取得中に設定が変わったら、その結果は捨てる */
  private readonly epochs = new Map<string, number>();
  /** ログアウトなどのたびに進める。その前に始まったトークンの更新に、書き戻させない */
  private readonly loginEpochs = new Map<string, number>();

  constructor(private readonly d: ToolServiceDeps) {
    this.drivers = new Map(d.drivers.map((x) => [x.kind, x]));
    if (this.drivers.size !== d.drivers.length) throw new Error("道具の種類（kind）が重複しています");
    for (const x of d.drivers) x.onToolsChanged?.((id) => d.changed?.tools(id));
  }

  kinds() {
    return [...this.drivers.values()].map(({ kind, label, description, multiple, fields }) => ({ kind, label, description, multiple, fields }));
  }

  /** 起動後にプラグインから道具の種類を追加する */
  registerDriver(driver: ToolDriver): void {
    if (this.drivers.has(driver.kind)) throw conflict(`道具の種類 '${driver.kind}' は既に登録されています`);
    this.drivers.set(driver.kind, driver);
    driver.onToolsChanged?.((id) => this.d.changed?.tools(id));
  }

  /** プラグインの無効化・削除時に道具の種類を外す。その種類の提供元のつなぎは閉じる */
  async unregisterDriver(kind: string): Promise<void> {
    if (!this.drivers.has(kind)) return;
    for (const p of await this.d.stores.toolProviders.list()) if (p.kind === kind) await this.close(p);
    this.drivers.delete(kind);
  }

  /** 道具側の設定欄を持たない単一提供元（プラグイン設定で完結するもの）を自動登録する */
  async ensurePluginProvider(driver: ToolDriver): Promise<void> {
    if (driver.multiple || driver.fields.length > 0) return;
    await this.lock.run("create", async () => {
      const existing = await this.d.stores.toolProviders.get(driver.kind);
      if (existing) return;
      await this.d.stores.toolProviders.upsert({
        id: driver.kind,
        kind: driver.kind,
        name: driver.label,
        enabled: true,
        config: driver.parseConfig({}),
        secrets: [],
        tools: [],
      });
    });
  }

  /** 指定 kind の有効な提供元の道具一覧を再取得する */
  async refreshByKind(kind: string): Promise<{ refreshed: number; errors: string[] }> {
    const all = (await this.d.stores.toolProviders.list()).filter((p) => p.kind === kind && p.enabled);
    const errors: string[] = [];
    for (const p of all) {
      const v = await this.refresh(p.id);
      if (v.check?.error) errors.push(v.check.error);
    }
    return { refreshed: all.length, errors };
  }

  // ── 提供元 ─────────────────────────────────────────────

  async list(): Promise<ToolProviderView[]> {
    return Promise.all((await this.d.stores.toolProviders.list()).map((p) => this.view(p)));
  }

  async get(id: string): Promise<ToolProviderView> {
    return this.view(await this.load(id));
  }

  create(input: ToolProviderInput): Promise<ToolProviderView> {
    return this.lock.run("create", async () => {
      const driver = this.driver(input.kind);
      const all = await this.d.stores.toolProviders.list();
      if (all.some((p) => p.id === input.id)) throw conflict(`道具の提供元 '${input.id}' は既に存在します`);
      if (!driver.multiple && all.some((p) => p.kind === input.kind)) throw conflict(`「${driver.label}」は登録済みです`);
      const p: ToolProviderConfig = {
        id: input.id,
        kind: input.kind,
        name: input.name,
        enabled: input.enabled ?? true,
        config: driver.parseConfig(input.config ?? {}),
        secrets: [],
        tools: [],
      };
      return this.view(await this.d.stores.toolProviders.upsert(p));
    });
  }

  update(id: string, patch: ToolProviderUpdate): Promise<ToolProviderView> {
    const { policies, expose, sampling, ...rest } = patch;
    const own = (p: ToolProviderConfig): ToolProviderConfig => {
      const { expose: cur, ...q } = p;
      const next = expose === undefined ? cur : (expose ?? undefined);
      return { ...q, ...(sampling ? { sampling } : {}), ...(policies ? { policies } : {}), ...(next ? { expose: [...new Set(next)] } : {}) };
    };
    if ((policies || sampling || expose !== undefined) && Object.values(rest).every((v) => v === undefined)) {
      // 決まりと絞り込みは呼ばれるたびに読むので、つないだものは閉じない
      return this.lock.run(id, async () => {
        const next = await this.d.stores.toolProviders.upsert(own(await this.load(id)));
        await this.d.changed?.provider(id);
        return this.view(next);
      });
    }
    return this.change(id, async (p) => ({
      ...own(p),
      name: patch.name ?? p.name,
      enabled: patch.enabled ?? p.enabled,
      config: patch.config ? this.driver(p.kind).parseConfig(patch.config) : p.config,
    }));
  }

  async delete(id: string): Promise<void> {
    await this.lock.run(id, async () => {
      const p = await this.load(id);
      if (this.drivers.get(p.kind)?.system) throw conflict(`「${p.name}」はシステムの道具なので削除できません。使わないときは無効にしてください`);
      const users = (await this.d.stores.agents.list()).filter((a) => a.tools.some((b) => b.providerId === id));
      if (users.length) throw conflict(`「${p.name}」の道具を使っている Bot があります: ${users.map((a) => a.name).join(", ")}。先に選択を外してください`);
      this.bump(id);
      await this.revoke(id);
      await this.d.stores.toolProviders.delete(id);
      for (const name of [...p.secrets, ...(this.drivers.get(p.kind)?.internalSecrets ?? [])]) await this.d.stores.secrets.delete(toolSecretRef(id, name));
      await this.close(p);
      await this.d.changed?.provider(id);
    });
  }

  async setSecret(id: string, name: string, value: string): Promise<void> {
    await this.change(id, async (p) => {
      const driver = this.driver(p.kind);
      if (!driver.fields.some((f) => f.type === "secret" && f.name === name)) throw invalid(`'${name}' という秘密の項目はありません`);
      driver.checkSecret?.(name, value);
      await this.d.stores.secrets.set(toolSecretRef(id, name), value);
      return { ...p, secrets: [...new Set([...p.secrets, name])] };
    });
  }

  async deleteSecret(id: string, name: string): Promise<void> {
    await this.change(id, async (p) => {
      if (!p.secrets.includes(name)) return p;
      await this.d.stores.secrets.delete(toolSecretRef(id, name));
      return { ...p, secrets: p.secrets.filter((s) => s !== name) };
    });
  }

  /**
   * 道具の一覧を取り直す。失敗したら理由だけを残し、前の一覧は消さない。
   * auto はユーザーの操作によらないもの（起動時、サーバーからの知らせ）。外のサーバーの道具は、今の定義を変えない。
   */
  async refresh(id: string, o: { auto?: boolean } = {}): Promise<ToolProviderView> {
    const p = await this.load(id);
    const epoch = this.epochs.get(id);
    let tools: ToolDefinition[] | undefined;
    let error: string | undefined;
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const driver = this.driver(p.kind);
      const ms = driver.discoverTimeoutMs ?? DEFAULT_DISCOVER_TIMEOUT_MS;
      const found = await Promise.race([
        driver.discover(this.runtime(p), ac.signal),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error(`${ms / 1000} 秒以内に応答がありませんでした`));
            ac.abort();
          }, ms);
        }),
      ]);
      tools = [...new Map(found.map((t) => [t.name, t])).values()];
    } catch (e) {
      error = (e as Error)?.message || String(e);
      this.d.logger.warn("tool discovery failed", { providerId: id, error });
    } finally {
      clearTimeout(timer);
    }
    return this.lock.run(id, async () => {
      const cur = await this.load(id);
      if (this.epochs.get(id) !== epoch) return this.view(cur);
      const check = { at: this.d.clock.now().toISOString(), ...(error ? { error } : {}) };
      if (!tools) return this.view(await this.d.stores.toolProviders.upsert({ ...cur, check }));
      const { changedTools: _, ...rest } = cur;
      const merged = mergeTools(cur.tools, tools, !!o.auto && !!this.drivers.get(cur.kind)?.remoteTools);
      return this.view(await this.d.stores.toolProviders.upsert({ ...rest, tools: merged.tools, ...(merged.changed.length ? { changedTools: merged.changed } : {}), check }));
    });
  }

  // ── ログイン ───────────────────────────────────────────

  /** 開く URL を返す */
  async startLogin(id: string, o: { redirectUrl: string; userId: string }): Promise<{ url: string }> {
    const p = await this.load(id);
    return this.loginOf(p).start(this.runtime(p), o);
  }

  /** 認可サーバーから戻ってきた。つなぎ直して、道具の一覧も取り直す */
  async finishLogin(params: URLSearchParams, userId: string): Promise<{ providerId: string }> {
    for (const driver of this.drivers.values()) {
      const done = await driver.login?.finish(params, userId, async (id) => this.runtime(await this.load(id)));
      if (!done) continue;
      await this.change(done.providerId, async (p) => p);
      await this.refresh(done.providerId, { auto: true });
      return done;
    }
    throw invalid("ログインの手続きが見つかりません。もう一度、最初からやり直してください");
  }

  async logout(id: string): Promise<ToolProviderView> {
    const login = this.loginOf(await this.load(id));
    return this.change(id, async (p) => {
      await this.revoke(id);
      await login.logout(this.runtime(p));
      return p;
    });
  }

  private loginOf(p: ToolProviderConfig): NonNullable<ToolDriver["login"]> {
    const login = this.driver(p.kind).login;
    if (!login) throw invalid(`「${p.name}」にログインはありません`);
    return login;
  }

  // ── 定型文とログ ───────────────────────────────────────

  async prompts(id: string): Promise<ToolPrompt[]> {
    const { p, prompts } = await this.promptsOf(id);
    return prompts.list(this.runtime(p));
  }

  async prompt(id: string, q: { name: string; args: Record<string, string> }): Promise<ToolPromptResult> {
    const { p, prompts } = await this.promptsOf(id);
    return prompts.get(this.runtime(p), q.name, q.args);
  }

  async completePrompt(id: string, q: { name: string; arg: string; value: string; args: Record<string, string> }): Promise<string[]> {
    const { p, prompts } = await this.promptsOf(id);
    return prompts.complete(this.runtime(p), q);
  }

  async logs(id: string): Promise<ToolLogLine[]> {
    const p = await this.load(id);
    return this.driver(p.kind).logs?.(id) ?? [];
  }

  // ── サーバーの画面からの呼び出し ───────────────────────

  async appTool(id: string, name: string) {
    const { p, apps } = await this.appsOf(id);
    return apps.tool(this.runtime(p), name);
  }

  async callAppTool(id: string, name: string, args: Record<string, unknown>): Promise<unknown> {
    const { p, apps } = await this.appsOf(id);
    return apps.call(this.runtime(p), name, args, AbortSignal.timeout(APP_CALL_TIMEOUT_MS));
  }

  /** つないだものには関わらないので、閉じない */
  allowAppDomains(id: string, domains: string[]): Promise<void> {
    return this.lock.run(id, async () => {
      const p = await this.load(id);
      await this.d.stores.toolProviders.upsert({ ...p, appDomains: [...new Set([...(p.appDomains ?? []), ...domains])] });
    });
  }

  private async appsOf(id: string) {
    const p = await this.load(id);
    const { apps } = this.driver(p.kind);
    if (!apps) throw invalid(`「${p.name}」に画面はありません`);
    return { p, apps };
  }

  // ── スキル ─────────────────────────────────────────────

  async remoteSkills(id: string): Promise<RemoteSkill[]> {
    const { p, skills } = await this.skillsOf(id);
    return skills.list(this.runtime(p));
  }

  async remoteSkill(id: string, uri: string) {
    const { p, skills } = await this.skillsOf(id);
    return { provider: { id: p.id, name: p.name }, skill: await skills.fetch(this.runtime(p), uri) };
  }

  private async skillsOf(id: string) {
    const p = await this.load(id);
    const { skills } = this.driver(p.kind);
    if (!skills) throw invalid(`「${p.name}」にスキルはありません`);
    if (!p.enabled) throw invalid(`「${p.name}」は無効になっています`);
    return { p, skills };
  }

  // ── 見張り ─────────────────────────────────────────────

  /** 変わったものを読む道具の名前。見張れない種類では undefined */
  watchTool(kind: string): string | undefined {
    return this.drivers.get(kind)?.watch?.tool;
  }

  async resources(id: string): Promise<{ uri: string; name: string }[]> {
    const { p, watch } = await this.watchOf(id);
    return watch.resources(this.runtime(p));
  }

  async watch(id: string, uris: string[], on: WatchEvents, signal: AbortSignal): Promise<void> {
    const { p, watch } = await this.watchOf(id);
    return watch.run(this.runtime(p), uris, on, signal);
  }

  // ── 続いている処理 ─────────────────────────────────────

  async waitTask(id: string, ref: string, o: Pick<ToolContext, "ask" | "generate"> & { signal: AbortSignal; onStatus?(text: string): void }): Promise<ToolResult> {
    const { p, tasks } = await this.tasksOf(id);
    return tasks.wait(this.runtime(p), ref, o);
  }

  async cancelTask(id: string, ref: string): Promise<void> {
    const { p, tasks } = await this.tasksOf(id);
    return tasks.cancel(this.runtime(p), ref);
  }

  private async tasksOf(id: string) {
    const p = await this.load(id);
    const { tasks } = this.driver(p.kind);
    if (!tasks) throw invalid(`「${p.name}」は、続きを待つ仕組みに対応していません`);
    return { p, tasks };
  }

  private async watchOf(id: string) {
    const p = await this.load(id);
    const { watch } = this.driver(p.kind);
    if (!watch) throw invalid(`「${p.name}」にリソースはありません`);
    if (!p.enabled) throw invalid(`「${p.name}」は無効になっています`);
    return { p, watch };
  }

  private async promptsOf(id: string) {
    const p = await this.load(id);
    const { prompts } = this.driver(p.kind);
    if (!prompts) throw invalid(`「${p.name}」に定型文はありません`);
    if (!p.enabled) throw invalid(`「${p.name}」は無効になっています`);
    return { p, prompts };
  }

  /** システムの道具がなければ登録し、あれば定義を今のものにする。無効にしてあるものは、そのままにする */
  async registerSystem(): Promise<void> {
    for (const { kind, label } of this.d.drivers.filter((x) => x.system)) {
      const all = await this.d.stores.toolProviders.list();
      const cur = all.find((p) => p.kind === kind);
      if (cur) {
        if (cur.enabled) await this.refresh(cur.id);
        continue;
      }
      if (all.some((p) => p.id === kind)) {
        this.d.logger.warn("system tool id is taken", { kind });
        continue;
      }
      await this.create({ id: kind, kind, name: label });
      await this.refresh(kind);
    }
  }

  /** サーバーの起動時に、有効な提供元の一覧を取り直す */
  async refreshAll(): Promise<void> {
    const all = (await this.d.stores.toolProviders.list()).filter((p) => p.enabled);
    await Promise.all(all.map((p) => this.refresh(p.id, { auto: true }).catch((e) => this.d.logger.warn("tool refresh failed", { providerId: p.id, error: String(e) }))));
  }

  async closeAll(): Promise<void> {
    await Promise.all((await this.d.stores.toolProviders.list()).map((p) => this.close(p)));
  }

  /** 切り詰めた結果の全文 */
  async output(id: string): Promise<string> {
    const o = await this.d.stores.toolOutputs.get(id);
    if (!o) throw notFound("tool output", id);
    return o.text;
  }

  /** 道具が作ったファイル */
  async file(id: string): Promise<ToolFile> {
    const f = await this.d.stores.toolFiles.get(id);
    if (!f) throw notFound("tool file", id);
    return f;
  }

  // ── Bot に渡す道具 ─────────────────────────────────────

  /**
   * 選ばれた道具を、保存済みの定義から組み立てる（提供元には問い合わせない）。
   * 使えないものは飛ばす。並びは名前順で、選んだ順では変わらない。
   */
  async collect(agent: AgentProfile): Promise<ToolSpec[]> {
    const specs = new Map<string, ToolSpec>();
    for (const binding of agent.tools) {
      const p = await this.d.stores.toolProviders.get(binding.providerId);
      const driver = p && this.drivers.get(p.kind);
      if (!p || !driver) {
        this.d.logger.warn("tool provider unavailable", { agentId: agent.id, providerId: binding.providerId });
        continue;
      }
      if (!p.enabled) continue;
      for (const name of binding.include) {
        if (!isExposed(p, name)) continue;
        const def = p.tools.find((t) => t.name === name);
        const callName = toolCallName(p.id, name, driver.multiple);
        if (!def || specs.has(callName)) {
          this.d.logger.warn(def ? "tool name conflicts" : "tool not found", { agentId: agent.id, providerId: p.id, tool: name });
          continue;
        }
        specs.set(callName, {
          name: callName,
          label: def.label,
          description: [def.description, binding.settings && driver.binding?.describe?.(name, binding.settings)].filter(Boolean).join("\n\n"),
          inputSchema: def.inputSchema,
          timeoutMs: driver.timeoutMs,
          origin: { providerId: p.id, tool: name },
          execute: async (args, ctx) => {
            // 実行中に設定が変わることがあるので、呼ばれた時点のものを使う
            const now = await this.d.stores.toolProviders.get(p.id);
            if (!now?.enabled || now.kind !== p.kind || !isExposed(now, name)) throw invalid("この道具は今は使えません");
            const { tasks } = this.d;
            if (name === driver.tasks?.tool) return tasks?.check(agent.id, p.id, (args as { id?: string } | undefined)?.id?.trim()) ?? { content: [] };
            const bot = await this.d.stores.agents.get(agent.id);
            const skills = bot && (await this.d.skills?.access(bot));
            const origin = await this.d.origin?.(agent.id, ctx.sessionId);
            const workDir = bot && (await this.workDir(agent.id));
            const shares = bot && (await this.d.shares?.access(bot));
            return driver.execute(this.runtime(now), name, args, {
              ...ctx,
              agentId: agent.id,
              ...(origin ? { origin } : {}),
              settings: bot?.tools.find((b) => b.providerId === p.id)?.settings ?? {},
              ...(skills ? { skills } : {}),
              ...(workDir ? { workDir } : {}),
              ...(shares ? { shares } : {}),
              ...(tasks && driver.tasks ? { later: (t) => tasks.add({ agentId: agent.id, providerId: p.id, tool: name, label: def.label ?? name }, ctx, t) } : {}),
              agentSecret: (n) => this.d.stores.secrets.get(agentSecretRef(agent.id, n)),
            });
          },
        });
      }
    }
    return [...specs.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
  }

  /** プラグインから呼べるかを添えた一覧。Bot の設定や会話が前提のものは unavailable に理由を入れる */
  async forPlugins(): Promise<PluginToolEntry[]> {
    const out = new Map<string, PluginToolEntry>();
    for (const p of await this.d.stores.toolProviders.list()) {
      const driver = this.drivers.get(p.kind);
      if (!p.enabled || !driver) continue;
      for (const def of p.tools) {
        const name = toolCallName(p.id, def.name, driver.multiple);
        if (!isExposed(p, def.name) || out.has(name)) continue;
        const unavailable = driver.binding ? "Bot ごとの設定が要るため、使えません" : agentOnly(driver, def.name) ? "Bot の会話や記録が前提のため、使えません" : undefined;
        out.set(name, { provider: p, def, name, ...(unavailable ? { unavailable } : {}) });
      }
    }
    return [...out.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
  }

  /** プラグインに代わって動かす道具。Bot の設定・秘密・スキルは渡さない */
  pluginSpec(e: PluginToolEntry, pluginId: string): ToolSpec {
    const { provider: p, def } = e;
    return {
      name: e.name,
      label: def.label,
      description: def.description,
      inputSchema: def.inputSchema,
      timeoutMs: this.driver(p.kind).timeoutMs,
      origin: { providerId: p.id, tool: def.name },
      execute: async (args, ctx) => {
        const now = await this.d.stores.toolProviders.get(p.id);
        if (!now?.enabled || now.kind !== p.kind || !isExposed(now, def.name)) throw invalid("この道具は今は使えません");
        return this.driver(p.kind).execute(this.runtime(now), def.name, args, { ...ctx, agentId: `plugin:${pluginId}`, settings: {}, agentSecret: async () => undefined });
      },
    };
  }

  // ── 予定のスクリプト ───────────────────────────────────

  /** その Bot がスクリプトに使う道具。使えなければ理由の文 */
  async scriptTool(agentId: string): Promise<{ providerId: string; tool: string } | string> {
    const agent = await this.agent(agentId);
    for (const b of agent.tools) {
      const p = await this.d.stores.toolProviders.get(b.providerId);
      const tool = p && this.drivers.get(p.kind)?.script?.tool;
      if (p && tool && p.enabled && isExposed(p, tool) && b.include.includes(tool)) return { providerId: p.id, tool };
    }
    return "スクリプトを先に動かすには、この Bot に「コマンドの実行」を選んでください";
  }

  async runScript(agentId: string, providerId: string, s: { command: string; cwd?: string; timeoutMs: number }, signal: AbortSignal): Promise<ScriptResult> {
    const p = await this.load(providerId);
    const agent = await this.agent(agentId);
    const skills = await this.d.skills?.access(agent);
    const shares = await this.d.shares?.access(agent);
    return this.driver(p.kind).script!.run(this.runtime(p), s, {
      signal,
      agentId,
      settings: agent.tools.find((b) => b.providerId === p.id)?.settings ?? {},
      ...(skills ? { skills } : {}),
      ...(shares ? { shares } : {}),
      agentSecret: (n) => this.d.stores.secrets.get(agentSecretRef(agentId, n)),
    });
  }

  // ── 裏で動いている処理 ─────────────────────────────────

  async jobs(agentId: string): Promise<ToolJob[]> {
    return [...[...this.drivers.values()].flatMap((x) => x.jobs?.list(agentId) ?? []), ...((await this.d.tasks?.jobs(agentId)) ?? [])].sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
  }

  async job(agentId: string, id: string): Promise<ToolJob> {
    return (await this.d.tasks?.get(agentId, id)) ?? this.jobOwner(agentId, id).get(agentId, id);
  }

  async stopJob(agentId: string, id: string): Promise<ToolJob> {
    if (await this.d.tasks?.get(agentId, id)) return this.d.tasks!.cancel(agentId, id);
    return this.jobOwner(agentId, id).stop(agentId, id);
  }

  private jobOwner(agentId: string, id: string): NonNullable<ToolDriver["jobs"]> {
    const found = [...this.drivers.values()].find((x) => x.jobs?.list(agentId).some((j) => j.id === id));
    if (!found) throw notFound("job", id);
    return found.jobs!;
  }

  // ── 作業フォルダ ───────────────────────────────────────

  /** その Bot の作業フォルダ。作業フォルダを持つ道具を選んでいなければ undefined */
  async workDir(agentId: string): Promise<string | undefined> {
    const agent = await this.agent(agentId);
    for (const b of agent.tools) {
      const p = b.settings && (await this.d.stores.toolProviders.get(b.providerId));
      const dir = p && this.drivers.get(p.kind)?.binding?.workDir?.(b.settings!);
      if (dir) return dir;
    }
    return undefined;
  }

  // ── Bot ごとの設定 ─────────────────────────────────────

  /** 決まりの判断に使う。例外は呼び出し側が禁止として扱う */
  assess(kind: string, tool: string, args: unknown, settings: Record<string, unknown>): ToolAssessment | undefined {
    return this.drivers.get(kind)?.assess?.(tool, args, settings);
  }

  /** 「今後許可・今後拒否」の候補 */
  rememberOptions(provider: ToolProviderConfig, binding: ToolBinding, tool: string, args: unknown): { allow: RememberOption[]; deny: RememberOption[] } {
    const own = this.drivers.get(provider.kind)?.remember?.options(tool, args, binding.settings ?? {});
    if (own) {
      const wrap = (xs: typeof own.allow): RememberOption[] => xs.map((x) => ({ label: x.label, change: { settings: x.settings } }));
      return { allow: wrap(own.allow), deny: wrap(own.deny) };
    }
    const label = (binding.policies?.[tool] ?? provider.policies?.[tool])?.rules.length ? "この道具すべて（設定済みの条件に当てはまるものを除く）" : "この道具すべて";
    return { allow: [{ label, change: { policy: "allow" } }], deny: [{ label, change: { policy: "deny" } }] };
  }

  /** 登録した後の割り当て。条件付きの決まりは残す */
  applyChange(provider: ToolProviderConfig, binding: ToolBinding, tool: string, change: RememberChange): ToolBinding {
    if ("policy" in change) {
      const rules = (binding.policies?.[tool] ?? provider.policies?.[tool])?.rules ?? [];
      return { ...binding, policies: { ...binding.policies, [tool]: { action: change.policy, rules } } };
    }
    const driver = this.drivers.get(provider.kind);
    if (!driver?.remember) throw invalid("この道具には登録できません");
    return { ...binding, settings: driver.remember.apply(binding.settings ?? {}, change.settings) };
  }

  /** ユーザーが承認のカードで選んだものを、その Bot の決まりに足す */
  async remember(agentId: string, origin: { providerId: string; tool: string }, change: RememberChange): Promise<void> {
    const provider = await this.load(origin.providerId);
    const agent = await this.agent(agentId);
    if (!agent.tools.some((b) => b.providerId === origin.providerId)) throw invalid("この道具は、もう割り当てられていません");
    await this.d.stores.agents.upsert({ ...agent, tools: agent.tools.map((b) => (b.providerId === origin.providerId ? this.applyChange(provider, b, origin.tool, change) : b)) });
  }

  /** 保存する前に形を確かめる。設定のない種類では undefined */
  async parseBinding(providerId: string, agentId: string, raw: Record<string, unknown> | undefined): Promise<Record<string, unknown> | undefined> {
    const driver = this.drivers.get((await this.load(providerId)).kind);
    if (!driver?.binding) {
      if (raw && Object.keys(raw).length) throw invalid("この道具には、Bot ごとの設定はありません");
      return undefined;
    }
    return driver.binding.parse(raw ?? {}, agentId);
  }

  /** Bot を保存した後・消した後に呼ぶ。外した道具の処理を止め、使わなくなった秘密を消す */
  async agentChanged(prev: AgentProfile | null, next: AgentProfile | null): Promise<void> {
    if (!prev) return;
    await this.d.changed?.agent(prev.id);
    const keep = new Set(next ? await this.secretNames(next) : []);
    for (const name of await this.secretNames(prev)) if (!keep.has(name)) await this.d.stores.secrets.delete(agentSecretRef(prev.id, name));
    for (const b of prev.tools) {
      if (next?.tools.some((x) => x.providerId === b.providerId && x.include.length)) continue;
      const p = await this.d.stores.toolProviders.get(b.providerId);
      try {
        await (p && this.drivers.get(p.kind)?.releaseAgent?.(prev.id));
      } catch (e) {
        this.d.logger.warn("tool release failed", { agentId: prev.id, providerId: b.providerId, error: String(e) });
      }
    }
  }

  /** 秘密の項目と、値を保存済みか（値は返さない） */
  async agentSecrets(agentId: string): Promise<{ name: string; saved: boolean }[]> {
    const names = await this.secretNames(await this.agent(agentId));
    return Promise.all(names.map(async (name) => ({ name, saved: await this.d.stores.secrets.has(agentSecretRef(agentId, name)) })));
  }

  async setAgentSecret(agentId: string, name: string, value: string): Promise<void> {
    if (!(await this.secretNames(await this.agent(agentId))).includes(name)) throw invalid(`'${name}' という秘密の項目はありません。先に設定に足してください`);
    await this.d.stores.secrets.set(agentSecretRef(agentId, name), value);
  }

  private async agent(id: string): Promise<AgentProfile> {
    const a = await this.d.stores.agents.get(id);
    if (!a) throw notFound("agent", id);
    return a;
  }

  private async secretNames(a: AgentProfile): Promise<string[]> {
    const names = new Set<string>();
    for (const b of a.tools) {
      const p = b.settings && (await this.d.stores.toolProviders.get(b.providerId));
      for (const n of (p && this.drivers.get(p.kind)?.binding?.secretNames(b.settings!)) || []) names.add(n);
    }
    return [...names];
  }

  // ── 内部 ───────────────────────────────────────────────

  private driver(kind: string): ToolDriver {
    const d = this.drivers.get(kind);
    if (!d) throw invalid(`道具の種類 '${kind}' には対応していません`);
    return d;
  }

  private async load(id: string): Promise<ToolProviderConfig> {
    const p = await this.d.stores.toolProviders.get(id);
    if (!p) throw notFound("tool provider", id);
    return p;
  }

  private change(id: string, fn: (p: ToolProviderConfig) => Promise<ToolProviderConfig>): Promise<ToolProviderView> {
    return this.lock.run(id, async () => {
      const cur = await this.load(id);
      const next = await fn(cur);
      this.bump(id);
      if (JSON.stringify(next.config) !== JSON.stringify(cur.config)) await this.revoke(id);
      await this.d.stores.toolProviders.upsert(next);
      await this.close(next);
      await this.d.changed?.provider(id);
      return this.view(next);
    });
  }

  private bump(id: string): void {
    this.epochs.set(id, (this.epochs.get(id) ?? 0) + 1);
  }

  /** これより前に渡した runtime からは、内部の秘密を書けなくする。書きかけのものは待つ */
  private revoke(id: string): Promise<void> {
    this.loginEpochs.set(id, (this.loginEpochs.get(id) ?? 0) + 1);
    return this.lock.run(`secret:${id}`, async () => {});
  }

  private async close(p: ToolProviderConfig): Promise<void> {
    try {
      await this.drivers.get(p.kind)?.close?.(p.id);
    } catch (e) {
      this.d.logger.warn("tool provider close failed", { providerId: p.id, error: String(e) });
    }
  }

  private runtime(p: ToolProviderConfig): ToolProviderRuntime {
    const epoch = this.loginEpochs.get(p.id);
    return {
      id: p.id,
      name: p.name,
      config: p.config,
      secret: (name) => this.d.stores.secrets.get(toolSecretRef(p.id, name)),
      setInternalSecret: (name, value) =>
        this.lock.run(`secret:${p.id}`, async () => {
          if (!this.drivers.get(p.kind)?.internalSecrets?.includes(name)) throw new Error(`'${name}' は内部の秘密ではありません`);
          if (this.loginEpochs.get(p.id) !== epoch) return false;
          const ref = toolSecretRef(p.id, name);
          await (value === undefined ? this.d.stores.secrets.delete(ref) : this.d.stores.secrets.set(ref, value));
          return true;
        }),
    };
  }

  private async view(p: ToolProviderConfig): Promise<ToolProviderView> {
    const driver = this.drivers.get(p.kind);
    const login = await driver?.login?.status(this.runtime(p));
    return {
      ...p,
      system: !!driver?.system,
      ...(login ? { login } : {}),
      ...(driver?.prompts ? { prompts: true } : {}),
      ...(driver?.skills ? { skills: true } : {}),
      ...(driver?.logs ? { logs: true } : {}),
      ...(driver ? {} : { check: { at: p.check?.at ?? this.d.clock.now().toISOString(), error: `種類 '${p.kind}' には対応していません` } }),
      tools: p.tools.map((t) => ({
        ...t,
        callName: toolCallName(p.id, t.name, driver?.multiple ?? true),
        ...(driver && agentOnly(driver, t.name) ? { agentOnly: true } : {}),
        tokens: estimateTokens(JSON.stringify([t.name, t.description, t.inputSchema])),
      })),
    };
  }
}
