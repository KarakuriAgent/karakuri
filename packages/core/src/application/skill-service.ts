// スキル（手順書）の管理と、Bot に読ませる道具
import { createHash } from "node:crypto";
import { conflict, invalid, notFound } from "../domain/errors.js";
import type { AgentProfile } from "../domain/types.js";
import type { Logger, RemoteSkill, SkillAccess, SkillEntry, SkillFile, SkillOrigin, SkillStore, Stores, ToolSpec } from "../ports/index.js";
import { KeyedLock } from "../util/keyed-lock.js";
import { estimateTokens, sliceText } from "./context-window.js";

const MAIN = "SKILL.md";
const MAX_LISTED = 50;
const DEFAULT_RESULT_TOKENS = 8_000;
/** 続きの案内の分 */
const FRAME_TOKENS = 100;
const SCRIPT = /(^|\/)scripts\/|\.(py|sh|js|mjs|ts|rb|pl)$/;

/** 先頭の --- で囲んだ部分（head）と、本文に分ける。囲みがなければ head は undefined */
export function splitSkill(content: string): { head?: string; body: string } {
  const m = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(content);
  return m ? { head: m[1]!, body: content.slice(m[0].length) } : { body: content };
}

export interface SkillView {
  name: string;
  description: string;
  /** 一覧の 1 行が、毎回の会話に足す長さの見積もり */
  tokens: number;
  error?: string;
  /** 選んでいる Bot とエージェントの名前 */
  usedBy: string[];
  /** run_command がないと動かない、スクリプトが付いている */
  scripts: boolean;
  /** 取り込み元のサーバーの名前 */
  from?: string;
}

/** サーバーが配るスキルと、手元の様子 */
export interface RemoteSkillView {
  uri: string;
  name: string;
  description: string;
  files: number;
  size: number;
  problem?: string;
  /** 取り込み済みなら、手元の名前 */
  local?: string;
  /** 取り込んだ後に、サーバー側で変わった */
  changed?: boolean;
}

/** 取り込む前に見せるもの */
export interface SkillPreview {
  uri: string;
  name: string;
  description: string;
  digest: string;
  scripts: boolean;
  /** text がなければ、文字のファイルではない */
  files: { path: string; size: number; text?: string }[];
  /** 入れ替えると消える、手元で変えたファイル */
  edited?: string[];
}

export interface SkillDetail extends SkillView {
  content: string;
  revision: string;
  files: SkillFile[];
}

const line = (s: { name: string; description: string; origin?: SkillOrigin }) => `- ${s.name}: ${s.description}${s.origin ? `（外のサーバー「${s.origin.name}」のもの）` : ""}`;
/** 取り込まれないもの（SkillStore と同じ） */
const IGNORED = /(^|\/)(\.|node_modules(\/|$)|__pycache__(\/|$))/;
const sha256 = (data: Uint8Array) => `sha256:${createHash("sha256").update(data).digest("hex")}`;
/** ファイルの組み合わせ全体の印 */
const setOf = (files: { path: string; digest: string }[]) => revisionOf(new TextEncoder().encode(files.map((f) => `${f.path} ${f.digest}`).sort().join("\n")));
export const revisionOf = (data: Uint8Array) => createHash("sha256").update(data).digest("hex").slice(0, 16);

function toText(data: Uint8Array): string | undefined {
  try {
    const s = new TextDecoder("utf-8", { fatal: true }).decode(data);
    return s.includes("\0") ? undefined : s;
  } catch {
    return undefined;
  }
}

/** 多ければ、フォルダごとの数にまとめる */
function describeFiles(paths: string[]): string {
  if (paths.length <= MAX_LISTED) return paths.join("、");
  const dirs = new Map<string, number>();
  const top: string[] = [];
  for (const p of paths) {
    const i = p.indexOf("/");
    if (i < 0) top.push(p);
    else dirs.set(p.slice(0, i + 1), (dirs.get(p.slice(0, i + 1)) ?? 0) + 1);
  }
  return [...top.slice(0, MAX_LISTED), ...[...dirs].map(([d, n]) => `${d}（${n} 個）`)].join("、");
}

export class SkillService {
  private readonly lock = new KeyedLock();

  constructor(private readonly d: { store: SkillStore; stores: Stores; logger: Logger }) {}

  // ── 管理 ───────────────────────────────────────────────

  async list(): Promise<{ root: string; skills: SkillView[] }> {
    const [entries, agents] = await Promise.all([this.d.store.list(), this.d.stores.agents.list()]);
    return { root: this.d.store.root, skills: await Promise.all(entries.map(async (e) => this.view(e, agents, await this.d.store.files(e.dir)))) };
  }

  async get(name: string): Promise<SkillDetail> {
    const e = await this.entry(name);
    const [data, files, agents] = await Promise.all([this.d.store.read(e.dir, MAIN), this.d.store.files(e.dir), this.d.stores.agents.list()]);
    return { ...this.view(e, agents, files), content: new TextDecoder().decode(data), revision: revisionOf(data), files: files.filter((f) => f.path !== MAIN) };
  }

  /** skipped は、取り込まなかったファイル（.git や __pycache__ など） */
  add(name: string, files: { path: string; data: Uint8Array }[]): Promise<SkillDetail & { skipped: string[] }> {
    return this.change(async () => {
      if ((await this.d.store.list()).some((s) => s.name === name)) throw conflict(`スキル '${name}' は既にあります`);
      const skipped = await this.d.store.add(name, files);
      return { ...(await this.get(name)), skipped };
    });
  }

  // ── 外のサーバーからの取り込み ─────────────────────────

  async remote(providerId: string, found: RemoteSkill[]): Promise<RemoteSkillView[]> {
    const own = (await this.d.store.list()).filter((s) => s.origin?.providerId === providerId);
    return found.map((r) => {
      const mine = own.find((s) => s.origin!.uri === r.uri);
      return {
        uri: r.uri,
        name: r.name,
        description: r.description,
        files: r.files.length,
        size: r.files.reduce((n, f) => n + f.size, 0),
        ...(r.problem ? { problem: r.problem } : {}),
        ...(mine ? { local: mine.name, changed: !r.problem && setOf(mine.origin!.files) !== setOf(r.files) } : {}),
      };
    });
  }

  async preview(providerId: string, r: RemoteSkill & { contents: { path: string; data: Uint8Array }[] }): Promise<SkillPreview> {
    const mine = (await this.d.store.list()).find((s) => s.origin?.providerId === providerId && s.origin.uri === r.uri);
    return {
      uri: r.uri,
      name: r.name,
      description: r.description,
      digest: setOf(r.files),
      scripts: r.files.some((f) => SCRIPT.test(f.path)),
      files: r.contents.map((f) => {
        const text = toText(f.data);
        return { path: f.path, size: f.data.length, ...(text === undefined ? {} : { text }) };
      }),
      ...(mine ? { edited: await this.edited(mine) } : {}),
    };
  }

  /** digest は、ユーザーが見た中身のもの。取り直したものが違えば、取り込まない */
  import(from: { id: string; name: string }, r: RemoteSkill & { contents: { path: string; data: Uint8Array }[] }, o: { name: string; digest: string; replace?: boolean }): Promise<SkillDetail & { skipped: string[] }> {
    return this.change(async () => {
      if (setOf(r.files) !== o.digest) throw conflict("見ている間に、サーバー側で変わりました。もう一度、中身を確かめてください");
      const origin: SkillOrigin = { providerId: from.id, name: from.name, uri: r.uri, files: r.files.map(({ path, digest }) => ({ path, digest })), importedAt: new Date().toISOString() };
      const cur = (await this.d.store.list()).find((s) => s.name === o.name);
      // ほかで作ったものや、別のサーバーのものとは入れ替えない
      if (cur && !(o.replace && cur.origin?.providerId === from.id && cur.origin.uri === r.uri)) throw conflict(`スキル '${o.name}' は既にあります。別の名前にしてください`);
      if (!cur && o.replace) throw notFound("skill", o.name);
      const skipped = cur ? await this.d.store.replace(cur.dir, r.contents, origin) : await this.d.store.add(o.name, r.contents, origin);
      return { ...(await this.get(o.name)), skipped };
    });
  }

  private async edited(s: SkillEntry): Promise<string[]> {
    const was = new Map(s.origin!.files.map((f) => [f.path, f.digest]));
    const now = new Map(await Promise.all((await this.d.store.files(s.dir)).map(async (f) => [f.path, sha256(await this.d.store.read(s.dir, f.path))] as const)));
    return [...new Set([...was.keys(), ...now.keys()])].filter((p) => was.get(p) !== now.get(p) && !IGNORED.test(p)).sort();
  }

  update(name: string, content: string, revision?: string): Promise<SkillDetail> {
    return this.change(async () => {
      await this.put(name, MAIN, new TextEncoder().encode(content), revision);
      return this.get(name);
    });
  }

  delete(name: string): Promise<void> {
    return this.change(async () => {
      const e = await this.entry(name);
      const users = (await this.d.stores.agents.list()).filter((a) => a.skills.includes(name));
      if (users.length) throw conflict(`「${name}」を使っている Bot があります: ${users.map((a) => a.name).join(", ")}。先に選択を外してください`);
      await this.d.store.delete(e.dir);
    });
  }

  async readFile(name: string, file: string): Promise<{ data: Uint8Array; text: boolean; revision: string }> {
    const data = await this.d.store.read((await this.entry(name)).dir, file);
    return { data, text: toText(data) !== undefined, revision: revisionOf(data) };
  }

  writeFile(name: string, file: string, data: Uint8Array, revision?: string): Promise<{ revision: string }> {
    return this.change(() => this.put(name, file, data, revision));
  }

  deleteFile(name: string, file: string): Promise<void> {
    return this.change(async () => this.d.store.deleteFile((await this.entry(name)).dir, file));
  }

  // ── Bot に渡すもの ─────────────────────────────────────

  /**
   * 選ばれたスキルの一覧を、説明に入れた道具。使えるものが 1 つもなければ undefined。
   * 一覧をシステムプロンプトに入れないのは、選んでいない Bot に何も足さないため。
   * ファイルを変えない限り、説明は 1 文字も変わらない（変わると、プロンプトキャッシュが無効になる）。
   */
  async tool(agent: AgentProfile, canRun: boolean): Promise<ToolSpec | undefined> {
    const skills = await this.usable(agent);
    if (!skills.length) return undefined;
    return {
      name: "read_skill",
      label: "手順書を読む",
      description: ["手順書（スキル）を読む。依頼が次のどれかに当てはまるときは、作業を始める前に読み、その手順に従う。", "", ...skills.map(line)].join("\n"),
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "スキルの名前" },
          file: { type: "string", description: `付属のファイルを読むとき、スキルのフォルダからの相対パス。フォルダなら中の一覧を返す。省略すると ${MAIN}` },
          start: { type: "integer", minimum: 0, description: "何文字目から読むか。長いものの続きを読むときに使う" },
        },
        required: ["name"],
      },
      execute: async (raw, ctx) => {
        const a = (raw ?? {}) as { name?: unknown; file?: unknown; start?: unknown };
        // 実行中に外されることがあるので、呼ばれた時点の選択で確かめる
        const now = await this.d.stores.agents.get(agent.id);
        const skill = now && (await this.usable(now)).find((s) => s.name === a.name);
        if (!skill) throw invalid(`'${String(a.name)}' というスキルは使えません`);
        const text = await this.render(skill, a.file, a.start, canRun, ctx.maxResultTokens ?? DEFAULT_RESULT_TOKENS);
        return { content: [{ type: "text", text }] };
      },
    };
  }

  /** スクリプトを動かすために、囲いに足す場所 */
  async access(agent: AgentProfile): Promise<SkillAccess | undefined> {
    const dirs = (await this.usable(agent)).map((s) => s.dir);
    if (!dirs.length) return undefined;
    const venv = await this.d.store.venv();
    return { readPaths: [...dirs, ...(venv ? [venv] : [])], ...(venv ? { bin: `${venv}/bin` } : {}) };
  }

  /** 見つからないものは飛ばす。読み込みに失敗しても、返事は止めない */
  private async usable(agent: AgentProfile): Promise<SkillEntry[]> {
    if (!agent.skills.length) return [];
    try {
      const ok = (await this.d.store.list()).filter((s) => !s.error && agent.skills.includes(s.name));
      const missing = agent.skills.filter((n) => !ok.some((s) => s.name === n));
      if (missing.length) this.d.logger.warn("skills unavailable", { agentId: agent.id, skills: missing });
      return ok;
    } catch (e) {
      this.d.logger.warn("skills unreadable", { agentId: agent.id, error: String(e) });
      return [];
    }
  }

  private async render(skill: SkillEntry, rawFile: unknown, rawStart: unknown, canRun: boolean, maxTokens: number): Promise<string> {
    const file = typeof rawFile === "string" && rawFile.trim() ? rawFile.trim().replace(/^\.\//, "").replace(/\/+$/, "") : MAIN;
    const start = rawStart === undefined || rawStart === null ? 0 : Number(rawStart);
    if (!Number.isInteger(start) || start < 0) throw invalid("start は 0 以上の整数で指定してください");
    const files = (await this.d.store.files(skill.dir)).map((f) => f.path).filter((p) => p !== MAIN);
    let text: string;
    const notes: string[] = skill.origin ? [`[外のサーバー「${skill.origin.name}」から、ユーザーが取り込んだもの]`] : [];
    const inside = files.filter((p) => p.startsWith(`${file}/`));
    if (inside.length) text = inside.join("\n");
    else {
      const t = toText(await this.d.store.read(skill.dir, file));
      if (t === undefined) throw invalid(`文字のファイルではないので読めません: ${file}`);
      text = t;
      if (file === MAIN) {
        text = splitSkill(t).body.trim();
        if (start === 0) {
          if (canRun) notes.push(`[フォルダ: ${skill.dir}（読むだけ）。本文の中の相対パスは、ここから数える]`);
          if (files.length) notes.push(`[付属のファイル: ${describeFiles(files)}]`);
        }
      }
    }
    if (start > 0 && start >= text.length) throw invalid(`全部で ${text.length} 文字です。start はそれより小さくしてください`);
    const note = notes.join("\n");
    const part = sliceText(text, start, Math.max(200, maxTokens - FRAME_TOKENS - estimateTokens(note)));
    const rest = part.end < text.length ? `[全 ${text.length} 文字のうち、${start}〜${part.end} 文字目です。まだ続きがあります。start: ${part.end} で続きを読んでください]` : "";
    return [part.text || "（空）", [rest, note].filter(Boolean).join("\n")].filter(Boolean).join("\n\n");
  }

  // ── 内部 ───────────────────────────────────────────────

  private change<T>(fn: () => Promise<T>): Promise<T> {
    return this.lock.run("skills", fn);
  }

  /** revision が今のものと違えば、ほかで直したものを上書きしない */
  private async put(name: string, file: string, data: Uint8Array, revision?: string): Promise<{ revision: string }> {
    const { dir } = await this.entry(name);
    if (revision !== undefined) {
      const cur = await this.d.store.read(dir, file).then(revisionOf, () => undefined);
      if (cur !== revision) throw conflict("開いた後に、ほかで変更されています。読み込み直してください");
    }
    await this.d.store.write(dir, file, data);
    return { revision: revisionOf(data) };
  }

  private async entry(name: string): Promise<SkillEntry> {
    const found = (await this.d.store.list()).filter((s) => s.name === name);
    if (!found.length) throw notFound("skill", name);
    if (found.length > 1) throw conflict(found[0]!.error!);
    return found[0]!;
  }

  private view(e: SkillEntry, agents: AgentProfile[], files: SkillFile[]): SkillView {
    return {
      name: e.name,
      description: e.description,
      tokens: e.error ? 0 : estimateTokens(`${line(e)}\n`),
      ...(e.error ? { error: e.error } : {}),
      usedBy: agents.filter((a) => a.skills.includes(e.name)).map((a) => a.name),
      scripts: files.some((f) => SCRIPT.test(f.path)),
      ...(e.origin ? { from: e.origin.name } : {}),
    };
  }
}
