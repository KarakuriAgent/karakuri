// コマンドを 1 つずつに分けて、危険なものと、許可したものを見分ける（純粋関数のみ）。
// 文字を見るだけの補助で、守りの本命は囲い（sandbox.ts）。
import { strictest, type ToolAction, type ToolAssessment } from "@karakuri/core";
import { forEachChild, parse, type Command, type Redirection, type SyntaxNode, type Word } from "unbash";
import type { CommandSettings, DangerKind } from "./settings.js";

/** undefined は、実行するまで決まらない部分（$X など） */
type Arg = string | undefined;

export interface Piece {
  words: Arg[];
  kinds: DangerKind[];
  /** 名前だけで呼び、引数が後から足されず、ファイルにも書かない。許可の決まりを当てはめてよい */
  plain: boolean;
}

export interface Analysis {
  pieces: Piece[];
  /** 読み解けない部分がある */
  unclear: boolean;
}

const MAX_DEPTH = 8;
export const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
export const INTERPRETERS = new Set(["python", "python3", "node", "perl", "ruby", "php"]);
const FETCHERS = new Set(["curl", "wget"]);

/** 後ろに書いたコマンドを動かすもの。値は、次の語を値として取るオプション */
const WRAPPERS: Record<string, string[]> = {
  env: ["-u", "--unset", "-C", "--chdir", "-P"],
  command: [],
  builtin: [],
  exec: ["-a"],
  nohup: [],
  sudo: ["-u", "-g", "-h", "-p", "-C", "-r", "-t"],
  nice: ["-n"],
  time: [],
  timeout: ["-s", "--signal", "-k", "--kill-after"],
  gtimeout: ["-s", "--signal", "-k", "--kill-after"],
  caffeinate: ["-t", "-w"],
  xargs: ["-I", "-J", "-L", "-n", "-P", "-R", "-S", "-s", "-E", "-d", "-a"],
};
const GIT_VALUE_OPTIONS = ["-c", "-C", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--config-env", "--super-prefix"];

const DYNAMIC = new Set(["SimpleExpansion", "ParameterExpansion", "CommandExpansion", "ArithmeticExpansion", "ProcessSubstitution"]);

function isDynamic(node: SyntaxNode): boolean {
  if (DYNAMIC.has(node.type)) return true;
  let found = false;
  forEachChild(node, (c) => {
    found ||= isDynamic(c);
  });
  return found;
}
const wordOf = (w: Word): Arg => (isDynamic(w) ? undefined : w.value);

/** macOS では GIT と書いても git が動く */
export const baseName = (w: Arg) => w?.split("/").at(-1)!.toLowerCase();

const writesFile = (r: Redirection) => {
  if (r.type !== "Redirect" || r.operator === "<" || r.operator === "<&") return false;
  const to = r.target && wordOf(r.target);
  return !(to === "/dev/null" || (r.operator === ">&" && /^(\d+|-)$/.test(to ?? "")));
};

/** 先頭のオプションを飛ばした残り。-x=値 と -xV の形は、次の語を取らない */
function skipOptions(words: Arg[], valued: string[]): Arg[] {
  let i = 0;
  while (i < words.length) {
    const w = words[i];
    if (w === "--") return words.slice(i + 1);
    if (!w?.startsWith("-") || w === "-") break;
    i += valued.includes(w) ? 2 : 1;
  }
  return words.slice(i);
}

/** 名前を揃え、git は共通のオプションを除いたもの。危険と、止める決まりの比較に使う */
function normalize(words: Arg[]): Arg[] {
  const name = baseName(words[0]);
  const rest = words.slice(1);
  return [name, ...(name === "git" ? skipOptions(rest, GIT_VALUE_OPTIONS) : rest)];
}

/** -rf のようにまとめた書き方も見る */
const hasFlag = (args: Arg[], short: string, ...long: string[]) => {
  const end = args.indexOf("--");
  return (end < 0 ? args : args.slice(0, end)).some((a) => (a?.startsWith("--") ? long.some((l) => a === l || a.startsWith(`${l}=`)) : !!a && /^-[A-Za-z]/.test(a) && [...short].some((c) => a.includes(c))));
};

function dangersOf(words: Arg[]): DangerKind[] {
  const [name, ...args] = normalize(words);
  const [sub, ...rest] = args;
  const pair = `${sub} ${rest.find((a) => a && !a.startsWith("-"))}`;
  const out = new Set<DangerKind>();
  switch (name) {
    case "rm":
      if (hasFlag(args, "rRf", "--recursive", "--force")) out.add("delete");
      break;
    case "find":
      if (args.includes("-delete")) out.add("delete");
      break;
    case "git":
      if (sub === "clean" && hasFlag(rest, "f", "--force")) out.add("delete");
      if (sub === "push") {
        out.add("push");
        if (hasFlag(rest, "fd", "--force", "--force-with-lease", "--force-if-includes", "--delete", "--mirror", "--prune") || rest.some((a) => a && /^[+:]/.test(a))) out.add("discard");
      }
      if (
        (sub === "reset" && hasFlag(rest, "", "--hard", "--merge")) ||
        (sub === "checkout" && (hasFlag(rest, "f", "--force") || rest.includes("--") || rest.includes("."))) ||
        (sub === "switch" && hasFlag(rest, "fC", "--force", "--discard-changes", "--force-create")) ||
        (sub === "restore" && (!hasFlag(rest, "S", "--staged") || hasFlag(rest, "W", "--worktree"))) ||
        (sub === "branch" && hasFlag(rest, "D")) ||
        (sub === "stash" && (rest[0] === "drop" || rest[0] === "clear"))
      )
        out.add("discard");
      break;
    case "npm":
    case "pnpm":
    case "yarn":
    case "bun":
      if (args.includes("publish")) out.add("publish");
      break;
    case "gh":
      if (
        /^(pr|issue) (create|merge|close|reopen|comment|edit|review|delete)$/.test(pair) ||
        /^release (create|upload|edit|delete)$/.test(pair) ||
        /^repo (create|delete|edit|rename|archive)$/.test(pair) ||
        /^gist (create|edit|delete)$/.test(pair) ||
        (sub === "api" && hasFlag(rest, "XfF", "--method", "--field", "--raw-field", "--input"))
      )
        out.add("publish");
      break;
    case "cargo":
      if (sub === "publish") out.add("publish");
      break;
    case "docker":
    case "gem":
      if (sub === "push") out.add("publish");
      break;
    case "twine":
      if (sub === "upload") out.add("publish");
      break;
  }
  return [...out];
}

interface Flat extends Piece {
  node?: Command;
}

class Walker {
  readonly pieces: Flat[] = [];
  unclear = false;

  script(src: string, depth: number): void {
    if (depth > MAX_DEPTH) {
      this.unclear = true;
      return;
    }
    this.visit(parse(src), depth);
  }

  private visit(node: SyntaxNode, depth: number): void {
    if (node.type === "Script" && node.errors?.length) this.unclear = true;
    if (node.type === "Command") this.command(node, depth);
    if (node.type === "Pipeline") this.pipeline(node.commands as readonly SyntaxNode[], depth);
    forEachChild(node, (c) => this.visit(c, depth));
  }

  private command(node: Command, depth: number): void {
    const words = [...(node.name ? [wordOf(node.name)] : []), ...node.args.map((a) => (a.type === "Assignment" ? (isDynamic(a) ? undefined : a.text) : wordOf(a)))];
    const plain = !node.prefix.some((p) => p.type === "Assignment") && !node.redirects.some(writesFile);
    this.add(words, plain, depth);
    // sh <<E や bash <<< '…'
    if (SHELLS.has(baseName(words[0]) ?? "")) for (const r of node.redirects) this.input(r, depth);
    // bash <(curl …)、sh -c "$(curl …)"、eval "$(curl …)"
    if (this.runsText(words) && this.fetches(node)) this.pieces.push({ words: [...words], kinds: ["remote-script"], plain: false });
  }

  private add(words: Arg[], plain: boolean, depth: number): void {
    const name = baseName(words[0]);
    if (depth > MAX_DEPTH || (words.length > 0 && name === undefined)) this.unclear = true;
    const ok = plain && !!words[0] && !words[0].includes("/");
    const rest = words.slice(1);

    if (name && Object.hasOwn(WRAPPERS, name) && depth <= MAX_DEPTH) {
      let inner = skipOptions(rest, WRAPPERS[name]!);
      let clean = ok && name !== "xargs" && name !== "sudo" && inner.length === rest.length;
      if (name === "env" || name === "sudo") {
        const n = inner.findIndex((w) => w === undefined || !/^[A-Za-z_]\w*=/.test(w));
        if (n !== 0) clean = false;
        inner = n < 0 ? [] : inner.slice(n);
      }
      if (name === "timeout" || name === "gtimeout") inner = inner.slice(1);
      const split = rest.findIndex((w) => w === "-S" || w?.startsWith("--split-string"));
      if (name === "env" && split >= 0) this.unclear = true;
      if (inner.length) return this.add(inner, clean, depth + 1);
    }
    if (name && SHELLS.has(name)) {
      const at = rest.findIndex((w) => !!w && /^-[a-z]*c[a-z]*$/i.test(w));
      if (at >= 0) {
        const src = rest.slice(at + 1).find((w) => w === undefined || !w.startsWith("-"));
        if (src === undefined) this.unclear = true;
        else return this.script(src, depth + 1);
      }
    }
    if (name === "eval") {
      if (rest.includes(undefined)) this.unclear = true;
      else return this.script(rest.join(" "), depth + 1);
    }
    if (name === "find") {
      for (let i = 0; i < rest.length; i++) {
        if (!/^-(exec|execdir|ok|okdir)$/.test(rest[i] ?? "")) continue;
        const end = rest.findIndex((w, j) => j > i && (w === ";" || w === "+"));
        this.add(rest.slice(i + 1, end < 0 ? undefined : end), false, depth + 1);
      }
    }
    this.pieces.push({ words, kinds: dangersOf(words), plain: ok });
  }

  /** 左から右へ渡る文章を、シェルがそのまま実行する形 */
  private pipeline(nodes: readonly SyntaxNode[], depth: number): void {
    nodes.forEach((n, i) => {
      const c = n.type === "Redirected" ? undefined : n.type === "Command" ? n : undefined;
      if (!c || i === 0) return;
      const words = unwrap([...(c.name ? [wordOf(c.name)] : []), ...c.args.map((a) => (a.type === "Word" ? wordOf(a) : a.text))]);
      if (!readsProgram(words)) return;
      const before = nodes.slice(0, i);
      if (before.some((b) => this.fetches(b))) this.pieces.push({ words, kinds: ["remote-script"], plain: false });
      if (!SHELLS.has(baseName(words[0]) ?? "")) return;
      const prev = before.at(-1)!;
      if (prev.type !== "Command") return;
      for (const r of prev.redirects) this.input(r, depth);
      const text = prev.args.map((a) => (a.type === "Word" ? wordOf(a) : a.text));
      if (/^(echo|printf)$/.test(baseName(prev.name && wordOf(prev.name)) ?? "") && !text.includes(undefined)) this.script(text.filter((t) => !t!.startsWith("-")).join(" "), depth + 1);
    });
  }

  private input(r: Redirection, depth: number): void {
    if (r.type === "HereDoc") this.script(r.body.text, depth + 1);
    if (r.type === "HereString") {
      const src = r.target && wordOf(r.target);
      if (src === undefined) this.unclear = true;
      else this.script(src, depth + 1);
    }
  }

  private runsText(words: Arg[]): boolean {
    const [w] = unwrap(words);
    const name = baseName(w) ?? "";
    return SHELLS.has(name) || INTERPRETERS.has(name) || name === "eval" || name === "source" || name === ".";
  }

  private fetches(node: SyntaxNode): boolean {
    if (node.type === "Command" && node.name && FETCHERS.has(baseName(unwrap([wordOf(node.name), ...node.args.map((a) => (a.type === "Word" ? wordOf(a) : a.text))])[0]) ?? "")) return true;
    let found = false;
    forEachChild(node, (c) => {
      found ||= this.fetches(c);
    });
    return found;
  }
}

/** env や nohup などを外した中身 */
function unwrap(words: Arg[]): Arg[] {
  for (let i = 0; i < MAX_DEPTH; i++) {
    const name = baseName(words[0]);
    if (!name || !Object.hasOwn(WRAPPERS, name)) break;
    let inner = skipOptions(words.slice(1), WRAPPERS[name]!);
    while (inner[0] && /^[A-Za-z_]\w*=/.test(inner[0])) inner = inner.slice(1);
    if (name.endsWith("timeout")) inner = inner.slice(1);
    if (!inner.length) break;
    words = inner;
  }
  return words;
}

/** 標準入力をプログラムとして読むか（curl … | sh、… | python3 -）。sh x.sh や python3 -c は違う */
function readsProgram(words: Arg[]): boolean {
  const name = baseName(words[0]) ?? "";
  const args = words.slice(1);
  if (SHELLS.has(name)) return !args.some((a) => !!a && /^-[a-z]*c/i.test(a)) && (args.some((a) => !!a && /^-[a-z]*s/.test(a)) || args.every((a) => a?.startsWith("-")));
  return INTERPRETERS.has(name) && (args.length === 0 || args[0] === "-");
}

export function analyze(command: string): Analysis {
  const w = new Walker();
  w.script(command, 0);
  return { pieces: w.pieces, unclear: w.unclear };
}

/** 読むだけの定番。最初から許可する（Bot ごとに 1 つずつ外せる） */
export const SAFE_COMMANDS = ["ls", "pwd", "cd", "echo", "true", "cat", "head", "tail", "wc", "grep", "rg", "git status", "git log", "git diff", "git show"] as const;
/** 別のコマンドを動かしたり、ファイルに書いたりできるオプション。git は長い名前を途中まで書いても受け付ける */
const UNSAFE_OPTIONS: Record<string, RegExp> = { rg: /^--(pre|hostname-bin|search-zip)|^-[a-zA-Z]*z/, git: /^--(ou|ext|textc)/ };

function isSafe(p: Piece, disabled: string[]): boolean {
  const [name, sub] = p.words;
  const id = name === "git" ? `git ${sub}` : name;
  if (!p.plain || !SAFE_COMMANDS.includes(id as never) || disabled.includes(id!)) return false;
  const bad = UNSAFE_OPTIONS[name!];
  return !bad || p.words.every((w) => w !== undefined && !bad.test(w));
}

const startsWith = (words: Arg[], prefix: string[]) => prefix.every((x, i) => words[i] === x);
const DANGER_LABELS: Record<DangerKind, string> = {
  delete: "まとめて消すコマンド",
  discard: "変更を捨てる、または履歴を書き換えるコマンド",
  push: "外に送るコマンド",
  publish: "外に公開するコマンド",
  "remote-script": "取ってきたものをそのまま実行するコマンド",
};
export const dangerLabel = (k: DangerKind) => DANGER_LABELS[k];

/** cwd は、実際に動かす場所の絶対パス */
export function assessCommand(command: string, cwd: string, s: Pick<CommandSettings, "danger" | "commands" | "disabledSafe">): ToolAssessment | undefined {
  const { pieces, unclear } = analyze(command);
  const found: ToolAction[] = [];
  const reasons = new Set<string>();
  let all = !unclear && pieces.length > 0;

  for (const p of pieces) {
    const norm = normalize(p.words);
    const kinds = p.kinds.map((k) => ({ k, action: s.danger[k] ?? "ask" }));
    for (const { k, action } of kinds) {
      if (action === "allow") continue;
      found.push(action);
      reasons.add(DANGER_LABELS[k]);
    }
    let allowed = kinds.length > 0 && kinds.every((x) => x.action === "allow");
    for (const r of s.commands) {
      if (!("prefix" in r)) continue;
      if (r.action === "allow") allowed ||= p.plain && startsWith(p.words, r.prefix);
      else if (startsWith(norm, normalize(r.prefix) as string[])) {
        found.push(r.action);
        reasons.add(`登録したコマンド（${r.prefix.join(" ")}）`);
      }
    }
    all &&= allowed || isSafe(p, s.disabledSafe);
  }

  const exact = s.commands.flatMap((r) => ("exact" in r && r.exact === command && r.cwd === cwd ? [r.action] : []));
  const hard = strictest(["allow", ...found, ...exact]);
  // まったく同じコマンドは、ユーザーがそのもの自体を見て決めたので、種類の扱いより優先する。禁止には勝てない
  const atLeast = hard === "deny" || !exact.length ? hard : strictest(exact);
  if (atLeast !== "allow") return { atLeast, reasons: [...reasons] };
  return all || exact.length ? { allow: true } : undefined;
}
