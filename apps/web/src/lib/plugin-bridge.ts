/**
 * プラグイン自身の API（/v1/plugins/:id/api/*）の URL にする。収まらなければ undefined。
 * 文字列のまま確かめると %2e%2e や \ が URL の正規化で .. になって抜けるので、組み立てた後の URL で確かめる
 */
export function pluginApiUrl(pluginId: string, path: unknown, origin: string = window.location.origin): string | undefined {
  if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//") || /[\\\r\n]|%2f|%5c/i.test(path)) return undefined;
  const base = `/v1/plugins/${encodeURIComponent(pluginId)}/api`;
  let url: URL;
  try {
    url = new URL(base + path, origin);
  } catch {
    return undefined;
  }
  if (url.origin !== origin || (url.pathname !== base && !url.pathname.startsWith(`${base}/`))) return undefined;
  return url.pathname + url.search;
}
