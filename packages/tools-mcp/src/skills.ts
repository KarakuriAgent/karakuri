// サーバーが配る手順書（公式の拡張 io.modelcontextprotocol/skills）。一覧と、確かめながらの取得だけをする
import { createHash } from "node:crypto";
import type { ReadResourceResult } from "@modelcontextprotocol/client";
import { invalid, type RemoteSkill, splitSkill } from "@karakuri/core";
import { parse } from "yaml";
import type { Connection } from "./connections.js";
import { anything } from "./tasks.js";

const EXTENSION = "io.modelcontextprotocol/skills";
const MAIN = "SKILL.md";
const MAX_PAGES = 20;
const MAX_FILES = 512;
const MAX_BYTES = 16 * 1024 * 1024;

interface RawSkill {
  uri?: unknown;
  frontmatter?: { name?: unknown; description?: unknown };
  resources?: unknown;
}

export const hasSkills = (c: Connection) => !!c.client.getServerCapabilities()?.extensions?.[EXTENSION];

/** 項目の順番によらない文字列 */
const canonical = (v: unknown): string =>
  JSON.stringify(v, (_, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));

/** 取り込めない形なら、理由を付ける。一覧には出す */
function toSkill(raw: RawSkill): RemoteSkill {
  const uri = String(raw.uri);
  const name = String(raw.frontmatter?.name ?? "");
  const base = { uri, name, description: String(raw.frontmatter?.description ?? "").replace(/\s+/g, " ").trim(), files: [] };
  const bad = (problem: string): RemoteSkill => ({ ...base, problem });
  if (!uri.endsWith(`/${name}/${MAIN}`)) return bad("名前と場所が合っていません");
  if (raw.resources === "dynamic") return bad("中身がその場で作られるため、確かめられません");
  if (!Array.isArray(raw.resources)) return bad("ファイルの一覧がありません");
  const root = uri.slice(0, -MAIN.length);
  const files: RemoteSkill["files"] = [];
  for (const r of raw.resources as { uri?: unknown; digest?: unknown; size?: unknown }[]) {
    const { uri: at, digest, size } = r ?? {};
    if (typeof at !== "string" || !at.startsWith(root) || typeof digest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(digest) || !Number.isInteger(size) || (size as number) < 0) return bad("ファイルの一覧が正しくありません");
    let path: string;
    try {
      path = decodeURIComponent(at.slice(root.length));
    } catch {
      return bad("ファイルの一覧が正しくありません");
    }
    if (path.split("/").some((x) => !x || x === "." || x === "..") || /[\\\u0000-\u001f]/.test(path)) return bad("ファイルの場所が正しくありません");
    files.push({ path, digest, size: size as number });
  }
  if (!files.some((f) => f.path === MAIN) || new Set(files.map((f) => f.path)).size !== files.length) return bad("ファイルの一覧が正しくありません");
  if (files.length > MAX_FILES || files.reduce((n, f) => n + f.size, 0) > MAX_BYTES) return bad("大きすぎます");
  return { ...base, files: files.sort((a, b) => (a.path < b.path ? -1 : 1)) };
}

export async function listSkills(c: Connection, o: { timeout: number }): Promise<RemoteSkill[]> {
  if (!hasSkills(c)) return [];
  const out: RemoteSkill[] = [];
  let cursor: string | undefined;
  for (let n = 0; n < MAX_PAGES; n++) {
    const r = (await c.client.request({ method: "skills/list", params: cursor ? { cursor } : {} } as never, anything, o)) as { skills?: RawSkill[]; nextCursor?: string };
    out.push(...(r.skills ?? []).map(toSkill));
    cursor = r.nextCursor;
    if (!cursor) break;
  }
  return out;
}

export async function fetchSkill(c: Connection, uri: string, o: { timeout: number }): Promise<RemoteSkill & { contents: { path: string; data: Uint8Array }[] }> {
  if (!hasSkills(c)) throw invalid("このサーバーは、スキルを配っていません");
  const raw = ((await c.client.request({ method: "skills/get", params: { uri } } as never, anything, o)) as { skill?: RawSkill }).skill ?? {};
  const skill = toSkill(raw);
  if (skill.uri !== uri) throw invalid("サーバーが、頼んだものと違うスキルを返しました");
  if (skill.problem) throw invalid(`「${skill.name}」は取り込めません：${skill.problem}`);
  const root = uri.slice(0, -MAIN.length);
  const at = new Map((raw.resources as { uri: string }[]).map((r) => [decodeURIComponent(r.uri.slice(root.length)), r.uri]));
  const contents: { path: string; data: Uint8Array }[] = [];
  for (const f of skill.files) {
    const data = bytes(await c.client.readResource({ uri: at.get(f.path)! }, { ...o, cacheMode: "refresh" }), at.get(f.path)!);
    if (data.length !== f.size || `sha256:${createHash("sha256").update(data).digest("hex")}` !== f.digest) throw invalid(`中身が、書かれているハッシュと合いません：${f.path}。時間をおいて、もう一度試してください`);
    contents.push({ path: f.path, data });
  }
  // 一覧で見せた説明と、実際に読ませるものが違わないように
  const { head } = splitSkill(new TextDecoder().decode(contents.find((f) => f.path === MAIN)!.data));
  let own: unknown;
  try {
    own = parse(head ?? "");
  } catch {}
  if (canonical(own ?? null) !== canonical(raw.frontmatter ?? null)) throw invalid("SKILL.md の先頭の内容が、一覧のものと違います");
  return { ...skill, contents };
}

function bytes(r: ReadResourceResult, uri: string): Uint8Array {
  const x = r.contents.find((c) => c.uri === uri) ?? r.contents[0];
  if (x && "text" in x && typeof x.text === "string") return new TextEncoder().encode(x.text);
  if (x && "blob" in x && typeof x.blob === "string") return new Uint8Array(Buffer.from(x.blob, "base64"));
  throw invalid(`中身がありません：${uri}`);
}
