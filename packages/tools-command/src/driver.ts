import { invalid, type PromptContributor, type Stores, type ToolDefinition, type ToolDriver } from "@karakuri/core";
import { assessCommand } from "./analyze.js";
import { resolveCwd, startCommand, type Running } from "./runner.js";
import { MxcSandbox, type CommandSandbox } from "./sandbox.js";
import { asSettings, parseSettings, type CommandSettings } from "./settings.js";

const KIND = "command";
const DEFAULT_TIMEOUT_S = 120;
const MAX_TIMEOUT_S = 600;
const MAX_COMMAND_CHARS = 20_000;
/** ToolRunner が画面に流す長さ */
const PROGRESS_CHARS = 2_000;

const RUN: ToolDefinition = {
  name: "run_command",
  label: "コマンドの実行",
  defaultAction: "auto",
  description:
    "この Mac で、シェル（/bin/sh）のコマンドを実行し、出力と終了コードを得る。使えるフォルダは決まっていて、それ以外は読み書きできない。対話式の入力はできない。コマンドの後ろに & を付けて残した処理は、コマンドが終わるときに一緒に止まる。危険なコマンドは、ユーザーの承認を待つことがある。",
  inputSchema: {
    type: "object",
    properties: {
      command: { type: "string", description: "実行するコマンド" },
      cwd: { type: "string", description: "実行するフォルダ。作業フォルダからの相対か、絶対パス。省略時は作業フォルダ" },
      timeout_seconds: { type: "integer", minimum: 1, maximum: MAX_TIMEOUT_S, description: `制限時間（秒）。省略時は ${DEFAULT_TIMEOUT_S}` },
    },
    required: ["command"],
  },
};

export interface CommandToolsOptions {
  /** どの設定でも触れない場所（karakuri のデータとソース） */
  protectedPaths: string[];
  workRoot?: string;
  sandbox?: CommandSandbox;
}

interface RunArgs {
  command: string;
  cwd: string;
  timeoutS: number;
}

function parseRun(raw: unknown, s: CommandSettings): RunArgs {
  const a = (raw ?? {}) as Record<string, unknown>;
  if (typeof a.command !== "string" || !a.command.trim()) throw invalid("command に、実行するコマンドを指定してください");
  if (a.command.length > MAX_COMMAND_CHARS) throw invalid(`コマンドは ${MAX_COMMAND_CHARS} 文字までにしてください。長いものはファイルに書いてから実行してください`);
  if (a.command.includes("\0")) throw invalid("コマンドに使えない文字が入っています");
  const timeoutS = a.timeout_seconds === undefined || a.timeout_seconds === null ? DEFAULT_TIMEOUT_S : Number(a.timeout_seconds);
  if (!Number.isInteger(timeoutS) || timeoutS < 1 || timeoutS > MAX_TIMEOUT_S) throw invalid(`timeout_seconds は 1 以上 ${MAX_TIMEOUT_S} 以下の整数で指定してください`);
  return { command: a.command, cwd: resolveCwd(a.cwd, s), timeoutS };
}

/** コマンドの実行。囲いの中でだけ動かし、囲えないときは実行しない */
export function commandTools(o: CommandToolsOptions): ToolDriver {
  const sandbox = o.sandbox ?? new MxcSandbox();
  const settingsOptions = { workRoot: o.workRoot, protectedPaths: o.protectedPaths };
  const running = new Map<Running, string>();

  return {
    kind: KIND,
    label: "コマンド実行",
    description: "この Mac でコマンドを実行する。触れる場所は Bot ごとに決めたフォルダだけ（macOS のみ）",
    multiple: false,
    // 実際の制限時間は、囲いの側で守る
    timeoutMs: (MAX_TIMEOUT_S + 30) * 1000,
    fields: [],
    parseConfig: () => ({}),
    discover: async () => {
      await sandbox.check();
      return [RUN];
    },
    binding: {
      parse: async (raw, agentId) => ({ ...(await parseSettings(raw, agentId, settingsOptions)) }),
      secretNames: (s) => asSettings(s).env.flatMap((e) => (e.secret ? [e.name] : [])),
    },
    assess: (tool, raw, settings) => {
      if (tool !== RUN.name) return undefined;
      const s = asSettings(settings);
      const { command, cwd } = (raw ?? {}) as Record<string, unknown>;
      if (typeof command !== "string") return undefined;
      let at = "";
      try {
        at = resolveCwd(cwd, s);
      } catch {
        // 場所の間違いは、実行するときに Bot に伝える
      }
      return assessCommand(command, at, s);
    },
    execute: async (_p, tool, raw, ctx) => {
      if (tool !== RUN.name) throw invalid(`'${tool}' という道具はありません`);
      const settings = asSettings(ctx.settings);
      const args = parseRun(raw, settings);
      // 最初の出力は、開始を待っている間に届くことがある
      let started: Running | undefined;
      const p = await startCommand(
        {
          ...args,
          settings,
          agentSecret: ctx.agentSecret,
          timeoutMs: args.timeoutS * 1000,
          onOutput: () => started && ctx.onUpdate?.({ content: [{ type: "text", text: started.output.last(PROGRESS_CHARS) }] }),
        },
        { sandbox, protectedPaths: o.protectedPaths },
      );
      started = p;
      running.set(p, ctx.agentId);
      const stop = () => p.kill();
      ctx.signal?.addEventListener("abort", stop, { once: true });
      if (ctx.signal?.aborted) stop();
      try {
        const r = await p.done;
        const seconds = (r.durationMs / 1000).toFixed(1);
        const status = r.timedOut ? `[制限時間の ${args.timeoutS} 秒を過ぎたため、止めました]` : `[終了コード ${r.exitCode}、${seconds} 秒]`;
        return { content: [{ type: "text", text: `${p.output.text().trimEnd() || "（出力なし）"}\n${status}` }] };
      } finally {
        ctx.signal?.removeEventListener("abort", stop);
        running.delete(p);
      }
    },
    releaseAgent: async (agentId) => {
      for (const [p, id] of running) if (id === agentId) p.kill();
    },
    close: () => sandbox.close(),
  };
}

/** 使えるフォルダなどを Bot に伝える。秘密の値は、名前だけを伝える */
export function commandPrompt(stores: Pick<Stores, "toolProviders">): PromptContributor {
  return {
    id: KIND,
    contribute: async ({ agent }) => {
      for (const b of agent.tools) {
        if (!b.include.includes(RUN.name) || !b.settings) continue;
        const p = await stores.toolProviders.get(b.providerId);
        if (p?.kind !== KIND || !p.enabled) continue;
        const s = asSettings(b.settings);
        return [
          "# コマンドの実行",
          `- 作業フォルダ（読み書きできる）: ${s.workDir}`,
          ...(s.writePaths.length ? [`- ほかに読み書きできるフォルダ: ${s.writePaths.join("、")}`] : []),
          ...(s.readPaths.length ? [`- 読むだけのフォルダ: ${s.readPaths.join("、")}`] : []),
          "- これ以外の場所は読み書きできない。一時ファイルは /tmp ではなく $TMPDIR に置く（実行ごとに消える）",
          `- ネットワーク: ${s.network ? "インターネットにつながる。localhost と LAN にはつながらない" : "つながらない"}`,
          ...(s.env.length ? [`- 設定済みの環境変数: ${s.env.map((e) => (e.secret ? `${e.name}（秘密。値を表示しない）` : e.name)).join("、")}`] : []),
        ].join("\n");
      }
      return undefined;
    },
  };
}
