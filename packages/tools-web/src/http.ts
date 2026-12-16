// ページの取得。モデルが決めた URL を開くので、内部のネットワークには決してつながない
import { lookup as dnsLookup } from "node:dns";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { pipeline, type Readable } from "node:stream";
import { createBrotliDecompress, createGunzip } from "node:zlib";
import { invalid, upstream } from "@karakuri/core";

const MAX_REDIRECTS = 5;
/** 展開した後の大きさ。超えた分は読まない */
const MAX_BYTES = 3_000_000;

const blocked = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24],
  ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const) blocked.addSubnet(net, prefix, "ipv4");
// IPv4 を埋め込めるもの（Teredo・6to4）と文書用
for (const [net, prefix] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16]] as const) blocked.addSubnet(net, prefix, "ipv6");
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");

/** インターネット上のアドレスか。IPv6 は、割り当て済みの範囲だけを認める */
export function isPublicAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) return !blocked.check(ip, "ipv4");
  return v === 6 && globalV6.check(ip, "ipv6") && !blocked.check(ip, "ipv6");
}

export interface Page {
  url: string;
  contentType: string;
  body: Buffer;
  /** 大きすぎて途中までしか読んでいない */
  partial: boolean;
}
export interface FetchPageOptions {
  signal?: AbortSignal;
  /** テスト用 */
  isAllowed?: (ip: string) => boolean;
}

const refused = (host: string) => invalid(`'${host}' は、このマシンか内部のネットワークのアドレスなので開けません`);

export function parsePageUrl(raw: string, base?: string): URL {
  let url: URL;
  try {
    url = new URL(raw, base);
  } catch {
    throw invalid(`URL が正しくありません: ${raw.slice(0, 200)}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw invalid("http と https の URL だけを開けます");
  if (url.username || url.password) throw invalid("ユーザー名やパスワードを含む URL は開けません");
  return url;
}

export async function fetchPage(raw: string, o: FetchPageOptions = {}): Promise<Page> {
  let url = parsePageUrl(raw);
  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    const res = await open(url, o);
    const status = res.statusCode ?? 0;
    if (status >= 300 && status < 400 && res.headers.location) {
      res.destroy();
      url = parsePageUrl(res.headers.location, url.href);
      continue;
    }
    if (status < 200 || status >= 300) {
      res.destroy();
      throw upstream(`ページを開けませんでした（HTTP ${status}）`);
    }
    return { url: url.href, contentType: res.headers["content-type"] ?? "", ...(await readBody(res)) };
  }
  throw upstream("転送が多すぎるため、開くのをやめました");
}

function open(url: URL, { signal, isAllowed = isPublicAddress }: FetchPageOptions): Promise<IncomingMessage> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  // IP を直接書いたときは lookup が呼ばれない
  if (isIP(host) && !isAllowed(host)) throw refused(host);
  // 確かめたアドレスにそのままつなぐ。先に名前を引いて確かめるだけだと、つなぐときに別のアドレスへ変えられる
  const lookup: LookupFunction = (name, options, cb) =>
    dnsLookup(name, { ...options, all: true }, (err, found) => {
      if (err) return cb(err, "", 0);
      const first = found[0];
      if (!first || found.some((a) => !isAllowed(a.address))) return cb(refused(name) as NodeJS.ErrnoException, "", 0);
      if (options.all) cb(null, found);
      else cb(null, first.address, first.family);
    });
  return new Promise((resolve, reject) => {
    const req = (url.protocol === "https:" ? httpsRequest : httpRequest)(
      url,
      {
        agent: false,
        lookup,
        signal,
        headers: {
          "user-agent": "Mozilla/5.0 (compatible; karakuri)",
          accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5",
          "accept-language": "ja,en;q=0.8",
          "accept-encoding": "gzip, br",
        },
      },
      resolve,
    );
    req.on("error", (e: NodeJS.ErrnoException) => reject(e.code === "ENOTFOUND" ? upstream(`'${host}' というサイトは見つかりません`) : e));
    req.end();
  });
}

async function readBody(res: IncomingMessage): Promise<{ body: Buffer; partial: boolean }> {
  const encoding = (res.headers["content-encoding"] ?? "identity").trim().toLowerCase();
  let stream: Readable = res;
  if (encoding === "gzip" || encoding === "x-gzip") stream = pipeline(res, createGunzip(), () => {});
  else if (encoding === "br") stream = pipeline(res, createBrotliDecompress(), () => {});
  else if (encoding !== "identity") {
    res.destroy();
    throw upstream(`'${encoding}' という圧縮形式には対応していません`);
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const rest = MAX_BYTES - size;
    chunks.push((chunk as Buffer).subarray(0, rest));
    size += (chunk as Buffer).length;
    if (size > MAX_BYTES) break;
  }
  return { body: Buffer.concat(chunks), partial: size > MAX_BYTES };
}
