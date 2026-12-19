// ログインで使う URL の処理（純粋関数のみ）

export function normalizeServer(raw: string): string {
  const s = raw.trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[^/\s]+/i.test(s)) throw new Error("サーバーの URL は https:// から入れてください");
  return s;
}

/** URL のクエリを読む。アプリ専用の URL では URL クラスが当てにならないため、自分で分ける */
export function queryOf(url: string): Record<string, string> {
  const q = url.split("#")[0]!.split("?")[1] ?? "";
  const out: Record<string, string> = {};
  for (const pair of q.split("&")) {
    if (!pair) continue;
    const [k, v = ""] = pair.split("=");
    out[decodeURIComponent(k!)] = decodeURIComponent(v.replace(/\+/g, " "));
  }
  return out;
}
