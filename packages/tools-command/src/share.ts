// Bot どうしのファイルの共有。Bot が相手と権限を決めて、自分の作業フォルダのものをコピーして渡す（docs/shared-folder.md）
import { constants, createWriteStream, realpathSync } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, rm } from "node:fs/promises";
import { basename, join, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { invalid, MAIN_GROUP_ID, notFound, type AgentProfile, type Clock, type IdGenerator, type Share, type SharedAccess, type Stores, type ToolDefinition, type ToolDriver } from "@karakuri/core";
import { isSecretName } from "./catalog.js";
import { bothForms } from "./runner.js";
import { defaultWorkRoot, isInside, SHARED_DIR, userSecretPaths, workDirName } from "./settings.js";
import { Workspace } from "./workspace.js";

const MAX_FILES = 2_000;
const MAX_BYTES = 1024 ** 3;
const MAX_NAME_BYTES = 180;

export interface ShareView extends Share {
  /** 絶対パス */
  path: string;
}

export interface ShareServiceDeps {
  stores: Pick<Stores, "shares" | "agents" | "groups" | "settings">;
  /** その Bot の作業フォルダ。道具の設定になければ undefined */
  workDir(agentId: string): Promise<string | undefined>;
  ids: IdGenerator;
  clock: Clock;
  /** 作業フォルダの中にあっても、共有しない場所 */
  denied?(): string[];
  workRoot?: string;
}

/** フォルダの名前にする。区切り・制御文字・先頭の点を除く */
function folderName(raw: string): string {
  let name = raw.normalize("NFC").replace(/[/\\:\p{Cc}\p{Cf}]/gu, "_").replace(/^[.\s]+/, "").trim();
  while (Buffer.byteLength(name) > MAX_NAME_BYTES) name = [...name].slice(0, -1).join("");
  return name || "share";
}

const isDir = async (p: string) => (await lstat(p).catch(() => undefined))?.isDirectory() === true;

export class ShareService {
  readonly root: string;
  private readonly workRoot: string;
  /** フォルダと記録を合わせて変える間、ほかの変更を待たせる */
  private last: Promise<unknown> = Promise.resolve();

  constructor(private readonly d: ShareServiceDeps) {
    const root = d.workRoot ?? defaultWorkRoot();
    try {
      this.workRoot = realpathSync(root);
    } catch {
      this.workRoot = root; // まだない
    }
    this.root = join(this.workRoot, SHARED_DIR);
  }

  private lock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.last.then(fn, fn);
    this.last = run.catch(() => undefined);
    return run;
  }

  private groupDir = (groupId: string) => join(this.root, workDirName(groupId));

  /** リンクに置き換わっていない、今あるフォルダだけ。中の場所はリンクをたどった先で返す */
  private async real(groupId: string, folder = ""): Promise<string | undefined> {
    const base = await realpath(this.groupDir(groupId)).catch(() => undefined);
    if (!base) return undefined;
    const path = join(base, folder);
    return (await realpath(path).catch(() => undefined)) === path && (await isDir(path)) ? path : undefined;
  }

  private async mainId(groupId: string): Promise<string | undefined> {
    return groupId === MAIN_GROUP_ID ? (await this.d.stores.settings.get()).mainBotId : (await this.d.stores.groups.get(groupId))?.leadBotId;
  }

  private readable = (s: Share, id: string) => s.ownerId === id || s.to === null || s.to.includes(id);

  /** 今その Bot が触れる場所 */
  async access(agent: Pick<AgentProfile, "id" | "groupId">): Promise<SharedAccess | undefined> {
    const { id, groupId } = agent;
    if (!groupId) return undefined;
    if ((await this.mainId(groupId)) === id) {
      const all = await this.real(groupId);
      return all ? { read: [], write: [all] } : undefined;
    }
    const out: SharedAccess = { read: [], write: [] };
    for (const s of await this.d.stores.shares.list()) {
      if (s.groupId !== groupId || !this.readable(s, id)) continue;
      const path = await this.real(groupId, s.folder);
      if (path) out[s.ownerId === id || s.access === "write" ? "write" : "read"].push(path);
    }
    return out.read.length || out.write.length ? out : undefined;
  }

  /** グループの共有。フォルダがなくなったものは、記録も消す */
  list(groupId: string): Promise<ShareView[]> {
    return this.lock(() => this.current(groupId));
  }

  private async current(groupId: string): Promise<ShareView[]> {
    const out: ShareView[] = [];
    if (!(await this.real(groupId))) return out; // 置き場所ごと見えないときは、記録を残す
    for (const s of await this.d.stores.shares.list()) {
      if (s.groupId !== groupId) continue;
      const path = await this.real(groupId, s.folder);
      if (path) out.push({ ...s, path });
      else await this.d.stores.shares.delete(s.id);
    }
    return out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }

  /** その Bot が触れる共有。manage は、相手や権限を変えられるか */
  async visible(agentId: string): Promise<(ShareView & { manage: boolean; write: boolean })[]> {
    const { groupId } = await this.bot(agentId);
    const main = (await this.mainId(groupId)) === agentId;
    return (await this.list(groupId)).flatMap((s) => {
      const manage = main || s.ownerId === agentId;
      return manage || this.readable(s, agentId) ? [{ ...s, manage, write: manage || s.access === "write" }] : [];
    });
  }

  private async bot(id: string): Promise<AgentProfile & { groupId: string }> {
    const a = await this.d.stores.agents.get(id);
    if (a?.kind !== "bot" || !a.groupId) throw invalid("共有できるのは、グループに入っている Bot だけです");
    return { ...a, groupId: a.groupId };
  }

  /** ID か名前で、同じグループの Bot を選ぶ */
  private async targets(groupId: string, to: string[] | null, ownerId: string): Promise<string[] | null> {
    if (to === null) return null;
    const bots = (await this.d.stores.agents.list()).filter((a) => a.kind === "bot" && a.groupId === groupId);
    const ids = to.map((raw) => {
      const want = raw.trim().replace(/^@/, "").toLowerCase();
      const hit = bots.find((b) => b.id.toLowerCase() === want) ?? bots.find((b) => b.name.toLowerCase() === want);
      if (!hit) throw invalid(`'${raw}' という Bot は、同じグループにいません`);
      return hit.id;
    });
    const others = [...new Set(ids)].filter((x) => x !== ownerId);
    if (!others.length) throw invalid("共有する相手を 1 つ以上指定してください");
    return others;
  }

  /** 作業フォルダのものをコピーして共有する */
  async create(agentId: string, input: { path: string; to: string[] | null; access: Share["access"]; name?: string }): Promise<ShareView & { target: string; files: number; skipped: number }> {
    const { groupId } = await this.bot(agentId);
    const to = await this.targets(groupId, input.to, agentId);
    const workDir = await realpath((await this.d.workDir(agentId)) ?? join(this.workRoot, workDirName(agentId))).catch(() => undefined);
    if (!workDir) throw invalid("作業フォルダがまだないので、共有できるファイルがありません");
    if (!input.path.trim() || input.path.includes("\0")) throw invalid("path に、共有するファイルかフォルダを指定してください");
    const source = await realpath(resolve(workDir, input.path)).catch(() => undefined);
    if (!source) throw invalid(`見つかりません: ${input.path}`);
    if (source === workDir || !isInside(source, workDir)) throw invalid(`共有できるのは、作業フォルダ（${workDir}）の中のものだけです: ${input.path}`);
    if (relative(workDir, source).split(sep).some(isSecretName)) throw invalid(`秘密が入っていそうなファイル（.env や鍵など）なので、共有できません: ${input.path}`);

    await mkdir(this.groupDir(groupId), { recursive: true, mode: 0o700 });
    const base = await this.real(groupId);
    if (!base) throw invalid("共有フォルダを用意できませんでした");
    // 消えたフォルダの記録が残っていると、同じ名前で作ったときに、前の相手にも見えてしまう
    const { folder, dir } = await this.lock(async () => {
      await this.current(groupId);
      return this.newFolder(base, folderName(input.name?.trim() || basename(source)));
    });
    try {
      const target = join(dir, basename(source));
      const n = { files: 0, bytes: 0, skipped: 0 };
      await copy(source, target, n, await bothForms([...(this.d.denied?.() ?? []), ...userSecretPaths()]));
      if (!n.files) throw invalid(`共有できるファイルがありません: ${input.path}`);
      const share: Share = { id: this.d.ids.next("share"), groupId, ownerId: agentId, to, access: input.access, folder, createdAt: this.d.clock.now().toISOString() };
      await this.d.stores.shares.upsert(share);
      return { ...share, path: dir, target, files: n.files, skipped: n.skipped };
    } catch (e) {
      await rm(dir, { recursive: true, force: true });
      throw e;
    }
  }

  private async newFolder(base: string, name: string): Promise<{ folder: string; dir: string }> {
    for (let i = 1; i <= 1_000; i++) {
      const folder = i === 1 ? name : `${name} (${i})`;
      try {
        await mkdir(join(base, folder), { mode: 0o700 });
        return { folder, dir: join(base, folder) };
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      }
    }
    throw invalid("同じ名前の共有が多すぎます。name を変えてください");
  }

  private async load(groupId: string, id: string): Promise<Share> {
    const s = await this.d.stores.shares.get(id);
    if (!s || s.groupId !== groupId) throw notFound("共有", id);
    return s;
  }

  /** by は変える Bot。省くとユーザー */
  update(groupId: string, id: string, patch: { to?: string[] | null; access?: Share["access"] }, by?: string): Promise<ShareView> {
    return this.lock(() => this.change(groupId, id, patch, by));
  }

  private async change(groupId: string, id: string, patch: { to?: string[] | null; access?: Share["access"] }, by?: string): Promise<ShareView> {
    const s = await this.managed(groupId, id, by);
    const to = patch.to === undefined ? s.to : await this.targets(groupId, patch.to, s.ownerId);
    const next = await this.d.stores.shares.upsert({ ...s, to, access: patch.access ?? s.access });
    const path = await this.real(groupId, next.folder);
    if (!path) throw notFound("共有", id);
    return { ...next, path };
  }

  /** 共有を終え、コピーを消す */
  end(groupId: string, id: string, by?: string): Promise<void> {
    return this.lock(async () => {
      const s = await this.managed(groupId, id, by);
      const path = await this.real(groupId, s.folder);
      if (path) await rm(path, { recursive: true, force: true });
      await this.d.stores.shares.delete(id);
    });
  }

  private async managed(groupId: string, id: string, by?: string): Promise<Share> {
    const s = await this.load(groupId, id);
    if (by !== undefined && s.ownerId !== by && (await this.mainId(groupId)) !== by) {
      // 触れない共有は、あることも知らせない
      if (!this.readable(s, by)) throw notFound("共有", id);
      throw invalid("相手や権限を変えたり、共有を終えたりできるのは、共有した Bot とメインの Bot だけです");
    }
    return s;
  }

  async groupOf(agentId: string): Promise<string> {
    return (await this.bot(agentId)).groupId;
  }

  /** 画面のファイラー。まだなければ作る */
  async workspace(groupId: string): Promise<Workspace> {
    if (!(await this.d.stores.groups.get(groupId))) throw notFound("グループ", groupId);
    await mkdir(this.groupDir(groupId), { recursive: true, mode: 0o700 });
    return new Workspace(this.groupDir(groupId), "共有フォルダ");
  }

  /** 画面で動かす。共有のフォルダかその親なら、記録も合わせる */
  async move(groupId: string, from: string, to: string): Promise<{ path: string }> {
    const w = await this.workspace(groupId);
    return this.lock(async () => {
      const r = await w.move(from, to);
      const a = relative("/", resolve("/", from.replace(/^\/+/, "")));
      for (const s of await this.d.stores.shares.list()) {
        if (s.groupId === groupId && (s.folder === a || s.folder.startsWith(`${a}/`))) await this.d.stores.shares.upsert({ ...s, folder: r.path + s.folder.slice(a.length) });
      }
      return r;
    });
  }
}

/** 囲いの外で動くので、リンクはたどらない。秘密のファイル・リンク・ふつうでないファイルは飛ばす */
async function copy(from: string, to: string, n: { files: number; bytes: number; skipped: number }, denied: string[]): Promise<void> {
  const st = await lstat(from);
  if (isSecretName(basename(from)) || denied.some((p) => isInside(from, p)) || !(st.isDirectory() || st.isFile())) return void n.skipped++;
  if (st.isDirectory()) {
    await mkdir(to, { mode: 0o700 });
    for (const name of await readdir(from)) await copy(join(from, name), join(to, name), n, denied);
    return;
  }
  const f = await open(from, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const cur = await f.stat();
    // 途中のフォルダがリンクに替わっていないか、開いた後に確かめる（裏のコマンドが動いていることがある）
    const now = (await realpath(from).catch(() => undefined)) === from ? await lstat(from).catch(() => undefined) : undefined;
    if (!cur.isFile() || !now || now.ino !== cur.ino || now.dev !== cur.dev) return void n.skipped++;
    n.files++;
    n.bytes += cur.size;
    if (n.files > MAX_FILES || n.bytes > MAX_BYTES) throw invalid(`多すぎるか大きすぎるので、共有できません（${MAX_FILES.toLocaleString("en-US")} 個・1 GB まで）。必要なものだけを選んでください`);
    await pipeline(f.createReadStream({ autoClose: false }), createWriteStream(to, { flags: "wx", mode: 0o600 }));
  } finally {
    await f.close();
  }
}

const TO = { type: "array", items: { type: "string" }, description: "相手の Bot の id。グループの全員なら [\"all\"]" };
const ACCESS = { type: "string", enum: ["read", "write"], description: "read は読むだけ、write は書き換えと削除もできる" };

const SHARE: ToolDefinition = {
  name: "share_file",
  label: "ファイルを共有",
  defaultAction: "allow",
  description:
    "自分の作業フォルダにあるファイルかフォルダのコピーを、同じグループのほかの Bot に共有し、パスを返す。相手には知らせないので、返ったパスをメッセージで伝える。to を省くと全員、access を省くと読むだけになる。必要な相手にだけ、必要な権限で共有する。",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", description: "共有するファイルかフォルダ。作業フォルダからの相対か、絶対パス" },
      to: TO,
      access: ACCESS,
      name: { type: "string", description: "共有の名前。省略時はファイルの名前" },
    },
    required: ["path"],
  },
};

const LIST: ToolDefinition = {
  name: "list_shares",
  label: "共有の一覧",
  defaultAction: "allow",
  description: "自分が使える共有の一覧（ID・パス・共有した Bot・相手・権限）を得る。",
  inputSchema: { type: "object", properties: {} },
};

const CHANGE: ToolDefinition = {
  name: "change_share",
  label: "共有の変更・終了",
  defaultAction: "auto",
  description: "共有の相手や権限を変えるか、end で共有を終えてコピーを消す。できるのは、共有した Bot とグループのメインの Bot だけ。",
  inputSchema: {
    type: "object",
    properties: { share_id: { type: "string", description: "share_file か list_shares で得た ID" }, to: TO, access: ACCESS, end: { type: "boolean", description: "true なら共有を終え、コピーを消す" } },
    required: ["share_id"],
  },
};

function targetsOf(raw: unknown): string[] | null | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw) || !raw.length || !raw.every((x) => typeof x === "string")) throw invalid("to は、Bot の id の配列にしてください");
  return raw.includes("all") ? null : raw;
}

function accessOf(raw: unknown): Share["access"] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (raw !== "read" && raw !== "write") throw invalid("access は read か write にしてください");
  return raw;
}

const rights = (s: Pick<Share, "to" | "access">) => `相手: ${s.to?.join("、") ?? "グループの全員"}、権限: ${s.access === "write" ? "読み書き" : "読むだけ"}`;

export function shareTools(service: ShareService): ToolDriver {
  const reply = (text: string) => ({ content: [{ type: "text" as const, text }] });
  return {
    kind: "share",
    label: "ファイルの共有",
    description: "Bot が、相手と権限を決めて、同じグループの Bot にファイルを渡す",
    multiple: false,
    system: true,
    needsAgent: true,
    fields: [],
    parseConfig: () => ({}),
    discover: async () => [SHARE, LIST, CHANGE],
    execute: async (_p, tool, raw, ctx) => {
      const a = (raw ?? {}) as Record<string, unknown>;
      if (tool === LIST.name) {
        const list = await service.visible(ctx.agentId);
        return reply(list.map((s) => `- ${s.id}：${s.path}（共有した Bot: ${s.ownerId}、${rights(s)}${s.write ? "。自分は読み書きできる" : ""}）`).join("\n") || "使える共有はありません");
      }
      if (tool === SHARE.name) {
        if (typeof a.path !== "string") throw invalid("path に、共有するファイルかフォルダを指定してください");
        if (a.name !== undefined && typeof a.name !== "string") throw invalid("name は文字で指定してください");
        const s = await service.create(ctx.agentId, { path: a.path, to: targetsOf(a.to) ?? null, access: accessOf(a.access) ?? "read", ...(a.name ? { name: a.name } : {}) });
        return reply(`共有しました（${s.files} 個${s.skipped ? `。秘密のファイルやリンクなど ${s.skipped} 個は飛ばしました` : ""}）\n- パス: ${s.target}\n- ID: ${s.id}\n- ${rights(s)}\n相手には、このパスをメッセージで伝えてください`);
      }
      if (tool === CHANGE.name) {
        if (typeof a.share_id !== "string") throw invalid("share_id に、共有の ID を指定してください");
        const groupId = await service.groupOf(ctx.agentId);
        if (a.end === true) {
          await service.end(groupId, a.share_id, ctx.agentId);
          return reply("共有を終え、コピーを消しました");
        }
        const [to, access] = [targetsOf(a.to), accessOf(a.access)];
        if (to === undefined && !access) throw invalid("to・access・end のどれかを指定してください");
        const s = await service.update(groupId, a.share_id, { ...(to !== undefined ? { to } : {}), ...(access ? { access } : {}) }, ctx.agentId);
        return reply(`共有を変えました。${rights(s)}`);
      }
      throw invalid(`'${tool}' という道具はありません`);
    },
  };
}
