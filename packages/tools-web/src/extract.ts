// ページから本文だけを取り出し、Markdown にする
import { invalid, upstream } from "@karakuri/core";
import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import TurndownService from "turndown";
import type { Page } from "./http.js";

/** 本文の取り出しがこれより短ければ、失敗とみなしてページ全体を使う */
const MIN_ARTICLE_CHARS = 200;
const NOISE = "script,style,noscript,template,svg,iframe,nav,footer,[hidden],[aria-hidden=true]";

export interface Extracted {
  title?: string;
  text: string;
}

export function extractPage(page: Page): Extracted {
  const type = page.contentType.split(";")[0]!.trim().toLowerCase();
  const html = type === "text/html" || type === "application/xhtml+xml";
  if (!html && type && !/^text\/|[/+](json|xml|yaml|javascript)$/.test(type)) throw invalid(`'${type}' は読めません。読めるのは HTML と文字のファイルだけです`);
  const raw = decode(page, html || !type);
  if (!html && (type || !/<html|<!doctype html/i.test(raw.slice(0, 1000)))) return { text: raw.trim() };
  const result = extractHtml(raw, page.url);
  if (!result.text) throw upstream("本文を取り出せませんでした。JavaScript で表示するページの可能性があります");
  return result;
}

function decode(page: Page, html: boolean): string {
  const declared =
    /charset\s*=\s*["']?([\w-]+)/i.exec(page.contentType)?.[1] ??
    (html ? /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(page.body.subarray(0, 4096).toString("latin1"))?.[1] : undefined);
  try {
    return new TextDecoder(declared ?? "utf-8").decode(page.body);
  } catch {
    return new TextDecoder().decode(page.body);
  }
}

const parse = (html: string) => parseHTML(/<html[\s>]/i.test(html) ? html : `<!doctype html><html><body>${html}</body></html>`).document;

function extractHtml(html: string, url: string): Extracted {
  const doc = parse(html);
  const title = doc.querySelector("title")?.textContent?.trim().replace(/\s+/g, " ") || undefined;
  const base = resolve(doc.querySelector("base[href]")?.getAttribute("href") ?? "", url) ?? url;
  const md = markdown(base);

  // Readability は渡した文書を書き換えるので、ページ全体の分は先に作っておく
  const whole = parse(html);
  for (const el of whole.querySelectorAll(NOISE)) el.remove();
  let article: ReturnType<Readability["parse"]>;
  try {
    article = new Readability(doc as unknown as ConstructorParameters<typeof Readability>[0]).parse();
  } catch {
    article = null;
  }
  const text = article?.content ? md(article.content) : "";
  // トップページなどでは、フッターだけを本文とみなすことがある。リンクの URL は長さに数えない
  const enough = (article?.textContent ?? "").replace(/\s+/g, "").length >= MIN_ARTICLE_CHARS;
  return { title, text: (enough && text) || md(whole.body?.innerHTML ?? "") || text };
}

function resolve(href: string, base: string): string | undefined {
  try {
    const u = new URL(href, base);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : undefined;
  } catch {
    return undefined;
  }
}

function markdown(base: string): (html: string) => string {
  const td = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-" });
  td.remove(["script", "style", "noscript"]);
  td.addRule("image", { filter: "img", replacement: () => "" });
  td.addRule("link", {
    filter: "a",
    replacement: (content, node) => {
      const text = content.trim().replace(/\s+/g, " ");
      const raw = (node as unknown as { getAttribute(n: string): string | null }).getAttribute("href") ?? "";
      const href = raw.startsWith("#") ? undefined : resolve(raw, base);
      return text && href ? `[${text}](${href})` : content;
    },
  });
  td.addRule("cell", { filter: ["th", "td"], replacement: (c) => ` ${c.trim().replace(/\s*\n\s*/g, " ")} |` });
  td.addRule("row", { filter: "tr", replacement: (c) => `\n|${c.trim() ? ` ${c.trim()}` : ""}` });
  return (html) =>
    td
      .turndown(html)
      .replace(/[^\S\n]+$/gm, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
}

/** 検索結果の説明に混ざるタグと文字参照を外す */
export const plainText = (html: string): string => (/[<&]/.test(html) ? (parse(html).body?.textContent ?? "") : html).trim();
