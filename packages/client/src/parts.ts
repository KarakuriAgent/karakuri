// 部品で作る画面（プラグインのページ）の、描き方によらない扱い。Web とアプリで同じにする
import type { PluginInfoView, ServerEvent, UiField, UiPage } from "./api";
import { withoutBlankLines } from "./form";

/** 部品で作る設定タブのページ ID。plugin-sdk の SETTINGS_PAGE_ID と同じ */
export const SETTINGS_PAGE_ID = "settings";

/** 設定タブを出せるか。HTML なら入口のファイルが、部品なら印が要る */
export function hasSettingsTab(p: Pick<PluginInfoView, "ui" | "uiEntries">): boolean {
  const tab = p.ui?.settingsTab;
  return !!tab && (tab.kind === "parts" || !!p.uiEntries?.settingsTab);
}

/** 読み直しの間隔の下限（秒）。サーバーと同じ */
export const MIN_REFRESH_SECONDS = 5;

/** 見えている間に読み直す間隔（ミリ秒）。読み直さないなら undefined */
export function refreshMs(page: Pick<UiPage, "refreshSeconds"> | undefined): number | undefined {
  const s = page?.refreshSeconds;
  return typeof s === "number" && Number.isFinite(s) && s > 0 ? Math.max(s, MIN_REFRESH_SECONDS) * 1000 : undefined;
}

/** この画面が変わったという知らせか */
export function isPageChanged(e: ServerEvent | "ready", pluginId: string, pageId: string): boolean {
  return e !== "ready" && e.event.type === "plugin.page.changed" && e.event.pluginId === pluginId && e.event.pageId === pageId;
}

/** https: か data:image/ の画像だけ出す */
export function isSafeImageUrl(url: string): boolean {
  if (/^data:image\/[a-z0-9.+-]+[;,]/i.test(url)) return true;
  return /^https:\/\/[^\s]+$/i.test(url);
}

/** ほかの項目の値で、出すかどうか決まる入力欄 */
export function fieldVisible(f: Pick<UiField, "when">, values: Record<string, unknown>): boolean {
  return !f.when || [f.when.value].flat().includes(String(values[f.when.field] ?? ""));
}

/** フォームの最初の値。プラグインが渡した値、なければ defaultValue */
export function formInitialValues(fields: UiField[], values: Record<string, unknown> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    if (values && f.name in values && f.type !== "secret") out[f.name] = values[f.name];
    else if (f.defaultValue !== undefined && f.type !== "secret") out[f.name] = f.defaultValue;
    else if (f.type === "boolean") out[f.name] = false;
    else if (f.type === "select" && f.options?.[0]) out[f.name] = f.options[0].value;
  }
  return out;
}

/** 必須の欄で、まだ埋まっていないものがあるか */
export function formMissing(fields: UiField[], values: Record<string, unknown>): boolean {
  return fields.some((f) => {
    if (!fieldVisible(f, values) || !f.required || f.type === "boolean") return false;
    const v = values[f.name];
    if (f.type === "list") return !Array.isArray(v) || !(v as string[]).some((x) => x.trim());
    return v === undefined || v === null || v === "";
  });
}

/** 送る値。見えていない欄と、空の行と、空の secret を除く */
export function formSubmitValues(fields: UiField[], values: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    if (!fieldVisible(f, values) || !(f.name in values)) continue;
    const v = values[f.name];
    if (f.type === "secret" && (v === undefined || v === "")) continue;
    out[f.name] = v;
  }
  return withoutBlankLines(fields, out);
}
