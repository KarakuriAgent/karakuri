import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { getDefaultEnvironment } from "@modelcontextprotocol/client/stdio";
import { invalid, type ToolDriver } from "@karakuri/core";
import { openCommand } from "./connections.js";
import { mcpDriver } from "./driver.js";

interface Entry {
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd?: string;
  roots: string[];
}

const STDERR_CHARS = 2_000;
/** これより短い値は伏せない。ふつうの文章まで消えて、理由が読めなくなる */
const MIN_SECRET = 4;
/** 自動起動では PATH が短く、npx などが見つからない */
const EXTRA_PATH = ["/opt/homebrew/bin", "/usr/local/bin", dirname(process.execPath)];

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/** 使えない理由は、値を含めずに伝える。where は理由の頭に付ける場所 */
function parseEntry(where: string, v: unknown): Entry {
  const bad = (what: string) => invalid(`${where}${what}`);
  if (!isObject(v)) throw bad("形が正しくありません");
  const { command, args = [], env = {}, cwd, roots = [] } = v;
  if (typeof command !== "string" || !command.trim()) throw bad("command がありません");
  if (!strings(args)) throw bad("args は文字列の配列にしてください");
  if (!isObject(env) || !strings(Object.values(env))) throw bad("env の値は文字列にしてください");
  if (cwd !== undefined && (typeof cwd !== "string" || !isAbsolute(cwd))) throw bad("cwd は / で始まるパスにしてください");
  if (!strings(roots) || !roots.every(isAbsolute)) throw bad("roots は / で始まるパスの配列にしてください");
  return { command, args, env: env as Record<string, string>, ...(cwd ? { cwd } : {}), roots };
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** 「名前=値」を 1 行に 1 つ。空行と # で始まる行は飛ばす。理由に値を含めない */
export function parseEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const at = line.indexOf("=");
    const name = at < 0 ? "" : line.slice(0, at).trim();
    if (!ENV_NAME.test(name)) throw invalid(`環境変数の ${i + 1} 行目は「名前=値」の形にしてください。名前は英数字と _ で、数字から始めません`);
    let value = line.slice(at + 1).trim();
    if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.at(-1) === value[0]) value = value.slice(1, -1);
    env[name] = value;
  });
  return env;
}

/** 画面や API で入力したもの。env は秘密の値に置く */
function parseDirect(raw: Record<string, unknown>): Record<string, unknown> {
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : v);
  const list = (v: unknown) => (Array.isArray(v) ? v.map(text).filter((x) => x !== "") : v);
  const cwd = text(raw.cwd) || undefined;
  const e = parseEntry("", { command: text(raw.command), args: raw.args ?? [], cwd, roots: list(raw.roots ?? []) });
  return { source: "direct", command: e.command, ...(e.args.length ? { args: e.args } : {}), ...(e.cwd ? { cwd: e.cwd } : {}), ...(e.roots.length ? { roots: e.roots } : {}) };
}

/** コマンドで起動する MCP サーバー。コマンドは、画面や API で入力するか、Mac のファイルに書いたものから選ぶ */
export function mcpCommandTools(o: { file: string }): ToolDriver {
  const read = (): Record<string, unknown> => {
    let text: string;
    try {
      if (process.platform !== "win32" && statSync(o.file).mode & 0o077) throw invalid(`${o.file} を、ほかのユーザーも読めます。ターミナルで chmod 600 '${o.file}' を実行してください`);
      text = readFileSync(o.file, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw (e as { code?: unknown }).code === "invalid" ? e : invalid(`${o.file} を読めませんでした`);
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw invalid(`${o.file} が JSON として正しくありません`);
    }
    if (!isObject(json) || !isObject(json.mcpServers)) throw invalid(`${o.file} に mcpServers がありません`);
    return json.mcpServers;
  };
  const entry = (name: string): Entry => {
    const all = read();
    if (!Object.hasOwn(all, name)) throw invalid(`'${name}' は ${o.file} にありません`);
    return parseEntry(`mcp.json の '${name}' の `, all[name]);
  };

  /** 起動に失敗したときの理由。次の起動で消える */
  const logs = new WeakMap<object, string>();

  const driver = mcpDriver<{ name: string; entry: Entry }>({
    target: async (p) => {
      if (p.config.source !== "direct") {
        const name = String(p.config.server);
        return { name, entry: entry(name) };
      }
      const env = parseEnv((await p.secret("env")) ?? "");
      return { name: `#${p.id}`, entry: parseEntry("", { ...p.config, env }) };
    },
    reuse: ({ name, entry }) => JSON.stringify([name, entry]),
    open: async ({ entry: e }) => {
      let tail = "";
      let cut = false;
      const base = getDefaultEnvironment();
      const path = [e.env.PATH ?? base.PATH ?? "", ...EXTRA_PATH].filter(Boolean).join(delimiter);
      try {
        return await openCommand(
          { command: e.command, args: e.args, env: { ...base, ...e.env, PATH: path }, cwd: e.cwd ?? homedir() },
          e.roots.map((r) => ({ uri: pathToFileURL(r).href })),
          (chunk) => {
            tail += chunk;
            cut ||= tail.length > STDERR_CHARS;
            tail = tail.slice(-STDERR_CHARS);
          },
        );
      } catch (err) {
        // 途中で切れた値は伏せられないので、切り取った端の行は捨てる
        const whole = cut ? tail.slice(tail.indexOf("\n") + 1 || tail.length) : tail;
        const hidden = Object.values(e.env)
          .filter((v) => v.length >= MIN_SECRET)
          .sort((a, b) => b.length - a.length)
          .reduce((s, v) => s.replaceAll(v, "***"), whole.trim());
        const code = (err as NodeJS.ErrnoException)?.code;
        const why = code === "ENOENT" ? "コマンドか cwd のフォルダが見つかりません" : code === "EACCES" ? "実行する権限がありません" : "MCP のサーバーとして応答しませんでした";
        const wrapped = new Error("起動できませんでした", { cause: err });
        logs.set(wrapped, `起動できませんでした: ${why}${hidden ? `\n${hidden}` : ""}`);
        throw wrapped;
      }
    },
    explain: (e) => (e && typeof e === "object" ? logs.get(e) : undefined),
  });

  return {
    ...driver,
    kind: "mcp-command",
    label: "MCP（コマンド）",
    description: "この Mac で MCP サーバーを起動し、その道具を使う。サーバーは karakuri と同じ権限で動く",
    // 一覧を出すたびに、ファイルから読む
    get fields() {
      let names: string[] = [];
      let hint = `${o.file} の mcpServers に書いたものから選びます`;
      try {
        names = Object.keys(read());
        if (!names.length) hint = `まだありません。${o.file} に {"mcpServers":{"名前":{"command":"npx","args":["-y","…"]}}} の形で書き、chmod 600 を付けてください`;
      } catch (e) {
        hint = (e as Error).message;
      }
      const direct = { field: "source", value: "direct" };
      return [
        {
          name: "source",
          label: "登録のしかた",
          type: "select" as const,
          required: true,
          options: [
            { value: "direct", label: "ここで入力する" },
            { value: "file", label: "mcp.json から選ぶ" },
          ],
        },
        { name: "server", label: "サーバー", type: "select" as const, required: true, hint, options: names.map((n) => ({ value: n, label: n })), when: { field: "source", value: "file" } },
        { name: "command", label: "コマンド", type: "text" as const, required: true, hint: "例: npx。シェルは通しません", when: direct },
        { name: "args", label: "引数", type: "list" as const, hint: "1 行に 1 つ。例: -y と @modelcontextprotocol/server-filesystem@<版>", when: direct },
        { name: "env", label: "環境変数", type: "secret" as const, multiline: true, hint: "1 行に 1 つ、名前=値。保存時に暗号化され、あとから表示はされません", when: direct },
        { name: "cwd", label: "作業フォルダ", type: "text" as const, hint: "/ で始まるパス。省略するとホーム", when: direct },
        { name: "roots", label: "サーバーに伝えるフォルダ（roots）", type: "list" as const, hint: "1 行に 1 つ、/ で始まるパス", when: direct },
      ];
    },
    checkSecret: (name, value) => {
      if (name === "env") parseEnv(value);
    },
    parseConfig: (raw) => {
      const source = raw.source ?? (raw.server !== undefined ? "file" : "direct");
      if (source === "direct") return parseDirect(raw);
      if (source !== "file") throw invalid("登録のしかたを選んでください");
      if (typeof raw.server !== "string" || !raw.server) throw invalid("サーバーを選んでください");
      entry(raw.server);
      return { source: "file", server: raw.server };
    },
  };
}
