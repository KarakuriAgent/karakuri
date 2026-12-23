import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { toolPolicySchema } from "@karakuri/core";
import { PLUGIN_API_VERSION, PLUGIN_CAPABILITIES, SETTINGS_PAGE_ID, type PluginCapability, type PluginManifest } from "@karakuri/plugin-sdk";

export const MANIFEST_FILE = "karakuri-plugin.json";

export const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-]{0,23}$/;
export const PAGE_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

export const RESERVED_PLUGIN_IDS = new Set([
  "core",
  "system",
  "karakuri",
  "basic",
  "schedule",
  "web",
  "image",
  "command",
  "mcp",
  "mcp-http",
  "mcp-command",
]);

const capabilitySchema = z.enum(PLUGIN_CAPABILITIES);

const uiPageSchema = z
  .object({
    id: z.string().regex(PAGE_ID_RE, "ページ ID は英小文字・数字・- の 32 文字までにしてください"),
    label: z.string().trim().min(1).max(40),
    icon: z.string().trim().min(1).max(40).optional(),
    kind: z.enum(["html", "parts"]).optional(),
    entry: z.string().min(1).max(300).optional(),
    placement: z.literal("sidebar"),
  })
  .refine((p) => p.kind === "parts" || !!p.entry, { message: "HTML のページには entry を書いてください", path: ["entry"] })
  .refine((p) => p.kind !== "parts" || !p.entry, { message: "部品で作るページ（kind: \"parts\"）に entry は書けません", path: ["entry"] });

const uiSettingsTabSchema = z
  .object({
    label: z.string().trim().min(1).max(40),
    kind: z.enum(["html", "parts"]).optional(),
    entry: z.string().min(1).max(300).optional(),
  })
  .refine((p) => p.kind === "parts" || !!p.entry, { message: "HTML の設定タブには entry を書いてください", path: ["entry"] })
  .refine((p) => p.kind !== "parts" || !p.entry, { message: "部品で作る設定タブ（kind: \"parts\"）に entry は書けません", path: ["entry"] });

const connectDomainSchema = z.string().regex(/^(https|wss):\/\/[a-z0-9.-]+(:\d{1,5})?$/i, "connectDomains は https:// または wss:// のオリジンで指定してください");

const uiSchema = z
  .object({
    pages: z
      .array(uiPageSchema)
      .max(20)
      .refine((ps) => new Set(ps.map((p) => p.id)).size === ps.length, "ページ ID が重複しています")
      .optional(),
    settingsTab: uiSettingsTabSchema.optional(),
    connectDomains: z.array(connectDomainSchema).max(20).optional(),
  })
  .refine((ui) => ui.settingsTab?.kind !== "parts" || !ui.pages?.some((p) => p.id === SETTINGS_PAGE_ID), {
    message: `設定タブを部品で作るときは、ページ ID '${SETTINGS_PAGE_ID}' を使えません`,
    path: ["pages"],
  });

export const pluginManifestSchema = z.object({
  id: z
    .string()
    .regex(PLUGIN_ID_RE, "プラグイン ID は英小文字・数字・- の 24 文字までにしてください")
    .refine((id) => !RESERVED_PLUGIN_IDS.has(id), "予約されたプラグイン ID は使えません"),
  name: z.string().trim().min(1).max(80),
  version: z.string().trim().min(1).max(40),
  apiVersion: z.number().int(),
  description: z.string().trim().max(400).optional(),
  entry: z.string().min(1).max(300),
  capabilities: z.array(capabilitySchema).default([]),
  ui: uiSchema.optional(),
});

export const pluginJudgeSchema = z.object({ modelId: z.string().min(1).max(300).optional(), guide: z.string().max(4000).optional() });

export const pluginConfigEntrySchema = z.object({
  enabled: z.boolean().optional(),
  path: z.string().min(1).max(1000).optional(),
  denyCapabilities: z.array(capabilitySchema).optional(),
  /** bots:channel でメッセージを送り込め、bots:read で会話を読め、bots:post で発言を足せる Bot ID の一覧 */
  allowedBots: z.array(z.string().min(1).max(200)).optional(),
  /** tools:call で呼ぶ道具の決まり（道具の名前ごと）と、自動判定のモデル・目安 */
  toolPolicies: z.record(z.string(), toolPolicySchema).optional(),
  toolJudge: pluginJudgeSchema.optional(),
});

export const pluginsConfigFileSchema = z.object({
  plugins: z.record(z.string(), pluginConfigEntrySchema).default({}),
});

export type PluginConfigEntry = z.infer<typeof pluginConfigEntrySchema>;
export type PluginsConfigFile = z.infer<typeof pluginsConfigFileSchema>;

/** プラグイン ID と組み込み以外の名前空間チェック（<pluginId> または <pluginId>:<name>） */
export function isNamespaced(pluginId: string, value: string): boolean {
  if (value === pluginId) return true;
  if (!value.startsWith(`${pluginId}:`)) return false;
  const sub = value.slice(pluginId.length + 1);
  return /^[a-z0-9][a-z0-9-]{0,23}$/.test(sub);
}

/** フォルダ外に出る相対パスやシンボリックリンクを拒否する */
export function resolveInsideDir(rootDir: string, relPath: string, opts: { mustExist?: boolean } = {}): string {
  if (!relPath || relPath.includes("\0")) throw new Error("パスが不正です");
  if (isAbsolute(relPath)) throw new Error(`相対パスで指定してください: ${relPath}`);
  const rootReal = realpathSync(rootDir);
  const target = resolve(rootReal, relPath);
  const rel = relative(rootReal, target);
  if (rel.startsWith("..") || isAbsolute(rel) || rel === "") {
    throw new Error(`フォルダ外のパスは指定できません: ${relPath}`);
  }
  if (existsSync(target)) {
    const targetReal = realpathSync(target);
    const relReal = relative(rootReal, targetReal);
    if (relReal.startsWith("..") || isAbsolute(relReal) || relReal === "") {
      throw new Error(`シンボリックリンクでフォルダ外に出ています: ${relPath}`);
    }
    return targetReal;
  }
  if (opts.mustExist) throw new Error(`ファイルが見つかりません: ${relPath}`);
  // 存在しない場合も、途中の親フォルダにフォルダ外へのシンボリックリンクがないか辿る
  let cur = resolve(target, "..");
  while (cur.startsWith(rootReal + sep) && cur !== rootReal) {
    if (existsSync(cur)) {
      const curReal = realpathSync(cur);
      const r = relative(rootReal, curReal);
      if (r.startsWith("..") || isAbsolute(r)) throw new Error(`シンボリックリンクでフォルダ外に出ています: ${relPath}`);
      break;
    }
    cur = resolve(cur, "..");
  }
  return target;
}

/** plugins.json が他ユーザーから読み書きできる権限なら拒否する */
export function assertPrivatePermissions(filePath: string): void {
  const st = lstatSync(filePath);
  if (st.isSymbolicLink()) throw new Error(`${filePath} にシンボリックリンクは使えません`);
  if ((st.mode & 0o077) !== 0) {
    throw new Error(`${filePath} はほかのユーザーからアクセスできる権限になっています。chmod 600 ${filePath} を実行してください`);
  }
}

/** 外部プラグインフォルダが他ユーザーから書き込み可能なら拒否する */
export function assertNotGroupOrWorldWritable(dirPath: string): void {
  const st = statSync(dirPath);
  if (!st.isDirectory()) throw new Error(`ディレクトリではありません: ${dirPath}`);
  if ((st.mode & 0o022) !== 0) {
    throw new Error(`${dirPath} はほかのユーザーから書き込み可能です。権限を絞ってください（chmod go-w）`);
  }
}

function isModulePackage(dir: string): boolean {
  try {
    return (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { type?: unknown }).type === "module";
  } catch {
    return false;
  }
}

/** karakuri-plugin.json を読み込んで検証する */
export function readManifest(dir: string): { manifest: PluginManifest; entryPath: string } {
  const manifestPath = join(dir, MANIFEST_FILE);
  if (!existsSync(manifestPath)) throw new Error(`${MANIFEST_FILE} が見つかりません`);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (e) {
    throw new Error(`${MANIFEST_FILE} の JSON が不正です: ${String(e)}`);
  }
  const parsed = pluginManifestSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new Error(`マニフェストが不正です (${first?.path.join(".") || "root"}): ${first?.message ?? "validation failed"}`);
  }
  const m = parsed.data;
  if (m.apiVersion !== PLUGIN_API_VERSION) {
    throw new Error(`マニフェストの apiVersion (${m.apiVersion}) に対応していません（対応版: ${PLUGIN_API_VERSION}）`);
  }
  const entryPath = resolveInsideDir(dir, m.entry, { mustExist: true });
  if (!/\.(mjs|js|ts)$/i.test(entryPath)) {
    throw new Error(`entry は .js / .mjs / .ts のいずれかにしてください: ${m.entry}`);
  }
  // CommonJS として読まれると、SDK や本体とは別の実体を読み込み、KarakuriError などが別のクラスになる
  if (/\.(js|ts)$/i.test(entryPath) && !isModulePackage(dir)) {
    throw new Error(`entry を .js / .ts にするときは、package.json に "type": "module" を書いてください（または .mjs にしてください）`);
  }
  const caps = [...new Set(m.capabilities)] as PluginCapability[];
  if (m.ui && caps.includes("ui")) {
    for (const p of m.ui.pages ?? []) if (p.entry) resolveInsideDir(dir, p.entry, { mustExist: true });
    if (m.ui.settingsTab?.entry) resolveInsideDir(dir, m.ui.settingsTab.entry, { mustExist: true });
  }
  return { manifest: { ...m, capabilities: caps }, entryPath };
}

/** plugins.json を読み込む。なければ空の設定 */
export function readPluginsConfig(filePath: string): { config: PluginsConfigFile; error?: string } {
  if (!existsSync(filePath)) return { config: { plugins: {} } };
  try {
    assertPrivatePermissions(filePath);
    const raw = JSON.parse(readFileSync(filePath, "utf8"));
    const parsed = pluginsConfigFileSchema.safeParse(raw);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      return { config: { plugins: {} }, error: `plugins.json が不正です (${first?.path.join(".") || "root"}): ${first?.message ?? "invalid"}` };
    }
    return { config: parsed.data };
  } catch (e) {
    return { config: { plugins: {} }, error: e instanceof Error ? e.message : String(e) };
  }
}
