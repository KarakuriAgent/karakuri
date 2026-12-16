// 承認のカードの「今後許可・今後拒否」で、登録できる候補を作る
import { analyze, baseName, type Piece } from "./analyze.js";
import { DANGER_LABELS, INTERPRETERS, SHELLS, type DangerKind } from "./catalog.js";
import type { CommandRule, CommandSettings } from "./settings.js";

export type CommandChange = { rule: CommandRule } | { danger: DangerKind[]; action: "allow" | "deny" };
export interface CommandOption {
  label: string;
  settings: CommandChange;
}

/** 2 語目が「何をするか」を表すもの。npm run のような、3 語目まで要るものは値に書く */
const SUBCOMMANDS: Record<string, string[]> = {
  git: ["stash", "remote", "submodule", "worktree"], npm: ["run"], pnpm: ["run"], yarn: ["run"], bun: ["run"], docker: ["compose", "image", "container", "volume", "network"],
  gh: ["pr", "issue", "repo", "release", "run", "workflow", "gist"], brew: ["services"], cargo: [], go: ["mod"], pip: [], pip3: [], uv: ["pip", "tool"], gem: [], bundle: [], kubectl: [], composer: [], poetry: [], terraform: [], dotnet: [], swift: ["package"], make: [],
};

/** 先頭の語。オプションや、実行するまで決まらない部分は入れない */
function prefixOf(p: Piece): string[] | undefined {
  const name = baseName(p.words[0]);
  if (!name) return undefined;
  const out = [name];
  if (!Object.hasOwn(SUBCOMMANDS, name)) return out;
  const depth = SUBCOMMANDS[name]!.includes(p.words[1] ?? "") ? 2 : 1;
  for (const w of p.words.slice(1, 1 + depth)) {
    if (!w || !/^[A-Za-z0-9][\w:.-]*$/.test(w)) break;
    out.push(w);
  }
  return out;
}

const short = (s: string) => {
  const line = s.replace(/\s+/g, " ").trim();
  return line.length > 60 ? `${line.slice(0, 60)}…` : line;
};
const byPrefix = (prefix: string[], action: "allow" | "deny"): CommandOption => ({ label: `「${prefix.join(" ")}」で始まるコマンド`, settings: { rule: { prefix, action } } });

export function rememberOptions(command: string, cwd: string, s: Pick<CommandSettings, "danger">): { allow: CommandOption[]; deny: CommandOption[] } {
  const { pieces, unclear } = analyze(command);
  const exact: CommandOption = { label: `まったく同じコマンド（${short(command)}、同じフォルダ）`, settings: { rule: { exact: command, cwd, action: "allow" } } };
  const kinds = [...new Set(pieces.flatMap((p) => p.kinds))].filter((k) => (s.danger[k] ?? "ask") !== "allow");
  const only = !unclear && pieces.length === 1 ? pieces[0] : undefined;

  const allow: CommandOption[] = [exact];
  if (only && kinds.length) allow.push({ label: `${kinds.map((k) => `「${DANGER_LABELS[k]}」`).join("と")}すべて`, settings: { danger: kinds, action: "allow" } });
  if (only?.plain && !kinds.length) {
    const prefix = prefixOf(only);
    // python などは中で何でもできるので、ここからは丸ごと許可させない
    if (prefix && !SHELLS.includes(prefix[0]!) && !INTERPRETERS.includes(prefix[0]!)) allow.unshift(byPrefix(prefix, "allow"));
  }
  const prefixes = new Map<string, string[]>();
  for (const p of pieces) {
    const x = prefixOf(p);
    if (x) prefixes.set(x.join(" "), x);
  }
  return { allow, deny: [...prefixes.values()].slice(0, 10).map((p) => byPrefix(p, "deny")) };
}

const keyOf = (r: CommandRule) => JSON.stringify("prefix" in r ? r.prefix : [r.exact, r.cwd, 0]);

/** 同じものが登録済みなら、新しい方に置き換える */
export function applyChange<S extends Pick<CommandSettings, "danger" | "commands">>(s: S, c: CommandChange): S {
  if ("danger" in c) return { ...s, danger: { ...s.danger, ...Object.fromEntries(c.danger.map((k) => [k, c.action])) } };
  return { ...s, commands: [...s.commands.filter((r) => keyOf(r) !== keyOf(c.rule)), c.rule] };
}
