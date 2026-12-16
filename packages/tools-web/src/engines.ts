// 検索の提供元。増やすときは、ここに 1 つ足す
import { invalid, upstream, type ToolField, type ToolProviderRuntime } from "@karakuri/core";
import { plainText } from "./extract.js";

export const PERIODS = ["day", "month", "year"] as const;
export interface SearchQuery {
  query: string;
  page: number;
  period?: (typeof PERIODS)[number];
}
export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
  date?: string;
}

export interface SearchEngine {
  id: string;
  label: string;
  /** この提供元を選んだときだけ画面に出す項目 */
  fields: ToolField[];
  /** 正しくなければ KarakuriError("invalid") を投げる */
  parseConfig?(raw: Record<string, unknown>): Record<string, unknown>;
  /** 登録したときと起動時の確認 */
  check(p: ToolProviderRuntime, signal: AbortSignal): Promise<void>;
  search(p: ToolProviderRuntime, q: SearchQuery, signal?: AbortSignal): Promise<SearchResult[]>;
}

const MAX_RESULTS = 10;
/** 検索語が日本語なら、日本語の結果を優先する */
const isJapanese = (s: string) => /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(s);
const str = (v: unknown) => (typeof v === "string" ? v : "");

async function get(label: string, url: URL, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (e) {
    init.signal?.throwIfAborted();
    const cause = (e as Error).cause as { code?: string } | undefined;
    throw upstream(`${label} に接続できません${cause?.code ? `（${cause.code}）` : ""}`);
  }
}

async function json(label: string, res: Response): Promise<any> {
  try {
    return await res.json();
  } catch {
    throw upstream(`${label} の応答を読み取れませんでした（HTTP ${res.status}）`);
  }
}

const searxng: SearchEngine = {
  id: "searxng",
  label: "SearXNG（自分のサーバー）",
  fields: [{ name: "url", label: "SearXNG の URL", type: "url", required: true, hint: "例：http://127.0.0.1:8080。SearXNG の settings.yml で、search.formats に json を足しておいてください" }],
  parseConfig: (raw) => {
    const url = str(raw.url).trim();
    if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)) throw invalid("SearXNG の URL を、http:// か https:// から入力してください");
    const u = new URL(url);
    if (u.username || u.password) throw invalid("SearXNG の URL に、ユーザー名やパスワードは入れられません");
    return { url };
  },
  // JSON が無効なことは、実際に検索しないと分からない
  check: async (p, signal) => void (await searxng.search(p, { query: "test", page: 1 }, signal)),
  search: async (p, q, signal) => {
    const base = str(p.config.url);
    const url = new URL("search", base.endsWith("/") ? base : `${base}/`);
    url.searchParams.set("q", q.query);
    url.searchParams.set("format", "json");
    url.searchParams.set("pageno", String(q.page));
    if (q.period) url.searchParams.set("time_range", q.period);
    if (isJapanese(q.query)) url.searchParams.set("language", "ja-JP");
    const res = await get("SearXNG", url, { signal, headers: { accept: "application/json" } });
    if (res.status === 403) throw upstream("SearXNG に断られました（HTTP 403）。settings.yml の search.formats に json があるか確かめてください");
    if (res.status === 429) throw upstream("SearXNG に断られました（HTTP 429）。回数の制限（limiter）にかかっています");
    if (!res.ok) throw upstream(`SearXNG がエラーを返しました（HTTP ${res.status}）`);
    const body = await json("SearXNG", res);
    if (!Array.isArray(body?.results)) throw upstream("SearXNG の応答ではありません。URL を確かめてください");
    const down = Array.isArray(body.unresponsive_engines) ? body.unresponsive_engines : [];
    if (!body.results.length && down.length) throw upstream(`SearXNG の検索元が応答していません: ${down.map((e: unknown) => [e].flat().join(" ")).join(", ").slice(0, 300)}`);
    return body.results.map((r: any) => ({ title: str(r?.title), url: str(r?.url), snippet: str(r?.content), date: str(r?.publishedDate).slice(0, 10) || undefined }));
  },
};

const BRAVE_URL = "https://api.search.brave.com/res/v1/web/search";
const BRAVE_PERIOD = { day: "pd", month: "pm", year: "py" };
const BRAVE_ERRORS: Record<string, string> = {
  SUBSCRIPTION_TOKEN_INVALID: "API キーが正しくありません",
  SUBSCRIPTION_NOT_FOUND: "この API キーで使えるプランがありません",
  RATE_LIMITED: "短い時間に検索しすぎています。少し待ってください",
  QUOTA_LIMITED: "プランの上限に達しました",
};

const brave: SearchEngine = {
  id: "brave",
  label: "Brave Search",
  fields: [{ name: "braveApiKey", label: "Brave Search の API キー", type: "secret", required: true, hint: "保存時に暗号化されます" }],
  // 起動のたびに有料の検索をしないよう、キーがあることだけを確かめる
  check: async (p) => {
    if (!(await p.secret("braveApiKey"))) throw invalid("Brave Search の API キーを設定してください");
  },
  search: async (p, q, signal) => {
    const key = await p.secret("braveApiKey");
    if (!key) throw invalid("Brave Search の API キーが設定されていません");
    const url = new URL(BRAVE_URL);
    url.searchParams.set("q", q.query);
    url.searchParams.set("count", String(MAX_RESULTS));
    url.searchParams.set("offset", String(q.page - 1));
    url.searchParams.set("result_filter", "web");
    url.searchParams.set("text_decorations", "false");
    if (q.period) url.searchParams.set("freshness", BRAVE_PERIOD[q.period]);
    if (isJapanese(q.query)) {
      url.searchParams.set("country", "JP");
      url.searchParams.set("search_lang", "jp");
    } else url.searchParams.set("country", "ALL");
    const res = await get("Brave Search", url, { signal, redirect: "error", headers: { accept: "application/json", "x-subscription-token": key } });
    const body = await json("Brave Search", res);
    if (!res.ok) {
      const { code, detail } = body?.error ?? {};
      throw upstream(`Brave Search: ${BRAVE_ERRORS[str(code)] ?? (str(detail).slice(0, 300) || "エラーが返りました")}（HTTP ${res.status}）`);
    }
    const results = Array.isArray(body?.web?.results) ? body.web.results : [];
    return results.map((r: any) => ({ title: plainText(str(r?.title)), url: str(r?.url), snippet: plainText(str(r?.description)), date: str(r?.page_age).slice(0, 10) || undefined }));
  },
};

export const ENGINES: SearchEngine[] = [searxng, brave];
export const limitResults = (all: SearchResult[]) => all.filter((r) => /^https?:\/\//.test(r.url)).slice(0, MAX_RESULTS);
