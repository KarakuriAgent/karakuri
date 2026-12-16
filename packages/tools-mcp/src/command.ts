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

/** 使えない理由は、値を含めずに伝える */
function parseEntry(name: string, v: unknown): Entry {
  const bad = (what: string) => invalid(`mcp.json の '${name}' の ${what}`);
  if (!isObject(v)) throw bad("形が正しくありません");
  const { command, args = [], env = {}, cwd, roots = [] } = v;
  if (typeof command !== "string" || !command.trim()) throw bad("command がありません");
  if (!strings(args)) throw bad("args は文字列の配列にしてください");
  if (!isObject(env) || !strings(Object.values(env))) throw bad("env の値は文字列にしてください");
  if (cwd !== undefined && (typeof cwd !== "string" || !isAbsolute(cwd))) throw bad("cwd は / で始まるパスにしてください");
  if (!strings(roots) || !roots.every(isAbsolute)) throw bad("roots は / で始まるパスの配列にしてください");
  return { command, args, env: env as Record<string, string>, ...(cwd ? { cwd } : {}), roots };
}

/** コマンドで起動する MCP サーバー。コマンドは、Mac のファイルに書いたものからだけ選べる */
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
    return parseEntry(name, all[name]);
  };

  /** 起動に失敗したときの理由。次の起動で消える */
  const logs = new WeakMap<object, string>();

  const driver = mcpDriver<{ name: string; entry: Entry }>({
    target: async (p) => {
      const name = String(p.config.server);
      return { name, entry: entry(name) };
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
      return [{ name: "server", label: "サーバー", type: "select" as const, required: true, hint, options: names.map((n) => ({ value: n, label: n })) }];
    },
    parseConfig: (raw) => {
      if (typeof raw.server !== "string" || !raw.server) throw invalid("サーバーを選んでください");
      entry(raw.server);
      return { server: raw.server };
    },
  };
}
