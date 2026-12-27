import { estimateTokens, invalid, type ToolDefinition, type ToolDriver, type ToolJob } from "@karakuri/core";
import { assessCommand } from "./analyze.js";
import { FILE_TOOL_NAMES } from "./catalog.js";
import { describeFolders, executeFileTool, FILE_TOOLS } from "./files.js";
import { JobStore, type Job } from "./jobs.js";
import { OutputCapture } from "./output.js";
import { applyChange, rememberOptions, type CommandChange } from "./remember.js";
import { resolveCwd, startCommand, type Running } from "./runner.js";
import { MxcSandbox, type CommandSandbox } from "./sandbox.js";
import { asSettings, MAX_RULES, parseSettings, SHARED_NOTE, withShares, type CommandSettings } from "./settings.js";

const KIND = "command";
const DEFAULT_TIMEOUT_S = 120;
const MAX_TIMEOUT_S = 600;
const MAX_COMMAND_CHARS = 20_000;
/** ToolRunner が画面に流す長さ */
const PROGRESS_CHARS = 2_000;
const BACKGROUND_MAX_MS = 24 * 60 * 60_000;
/** 画面に返す出力の末尾 */
const JOB_OUTPUT_CHARS = 50_000;
const DEFAULT_RESULT_TOKENS = 8_000;
/** 状態の行の分 */
const FRAME_TOKENS = 200;

const RUN: ToolDefinition = {
  name: "run_command",
  label: "コマンドの実行",
  defaultAction: "auto",
  description:
    "この Mac で、シェル（/bin/sh）のコマンドを実行し、出力と終了コードを得る。使えるフォルダは決まっていて、それ以外は読み書きできない。対話式の入力はできない。長くかかるものや動かし続けるものは background を true にする（& で残した処理は、コマンドが終わるときに一緒に止まる）。危険なコマンドは、ユーザーの承認を待つことがある。",
  inputSchema: {
    type: "object",
    properties: {
      command: { type: "string", description: "実行するコマンド" },
      cwd: { type: "string", description: "実行するフォルダ。作業フォルダからの相対か、絶対パス。省略時は作業フォルダ" },
      timeout_seconds: { type: "integer", minimum: 1, maximum: MAX_TIMEOUT_S, description: `制限時間（秒）。省略時は ${DEFAULT_TIMEOUT_S}。background では使わない` },
      background: { type: "boolean", description: "true なら裏で動かし、すぐに job_id を返す。出力は command_output で読む。最長 24 時間" },
    },
    required: ["command"],
  },
};

const OUTPUT: ToolDefinition = {
  name: "command_output",
  label: "裏のコマンドの確認",
  defaultAction: "allow",
  description: "run_command の background で動かしたコマンドの状態と、前回読んだ後の出力を得る。job_id を省くと一覧を返す。終わるのを待つために、続けて何度も呼ばない。",
  inputSchema: { type: "object", properties: { job_id: { type: "string", description: "run_command が返した job_id" } } },
};

const STOP: ToolDefinition = {
  name: "command_stop",
  label: "裏のコマンドの停止",
  defaultAction: "allow",
  description: "run_command の background で動かしたコマンドを止める。",
  inputSchema: { type: "object", properties: { job_id: { type: "string", description: "run_command が返した job_id" } }, required: ["job_id"] },
};

export interface CommandToolsOptions {
  /** どの設定でも触れない場所（karakuri のデータとソース） */
  protectedPaths: string[] | (() => string[]);
  /** スキルの置き場所。protectedPaths の中にあってよい */
  skillsDir?: string;
  workRoot?: string;
  /** Bot どうしの共有フォルダの根 */
  sharedRoot?: string;
  sandbox?: CommandSandbox;
}

interface RunArgs {
  command: string;
  cwd: string;
  timeoutS: number;
  background: boolean;
}

function parseRun(raw: unknown, s: CommandSettings, skillPaths: string[]): RunArgs {
  const a = (raw ?? {}) as Record<string, unknown>;
  if (typeof a.command !== "string" || !a.command.trim()) throw invalid("command に、実行するコマンドを指定してください");
  if (a.command.length > MAX_COMMAND_CHARS) throw invalid(`コマンドは ${MAX_COMMAND_CHARS} 文字までにしてください。長いものはファイルに書いてから実行してください`);
  if (a.command.includes("\0")) throw invalid("コマンドに使えない文字が入っています");
  const timeoutS = a.timeout_seconds === undefined || a.timeout_seconds === null ? DEFAULT_TIMEOUT_S : Number(a.timeout_seconds);
  if (!Number.isInteger(timeoutS) || timeoutS < 1 || timeoutS > MAX_TIMEOUT_S) throw invalid(`timeout_seconds は 1 以上 ${MAX_TIMEOUT_S} 以下の整数で指定してください`);
  return { command: a.command, cwd: resolveCwd(a.cwd, s, skillPaths), timeoutS, background: a.background === true };
}

const statusText = (j: Job): string =>
  ({ running: "実行中", exited: `終了（終了コード ${j.exitCode}）`, timeout: "最長の時間を過ぎたため停止", stopped: "停止済み", failed: "途中で失敗" })[j.status];

/** 先頭から、見積もりが maxTokens に収まる文字数 */
function fitting(text: string, maxTokens: number): number {
  if (estimateTokens(text) <= maxTokens) return text.length;
  let end = 0;
  for (let used = 0; end < text.length && (used += text.charCodeAt(end) < 128 ? 0.25 : 1) <= maxTokens; ) end++;
  const line = text.lastIndexOf("\n", end - 1) + 1;
  if (line > end * 0.8) return line;
  return /[\ud800-\udbff]/.test(text[end - 1] ?? "") ? end - 1 : end;
}

/** 前回の続きを読む */
function readJob(j: Job, maxTokens: number): string {
  const output = j.run?.output;
  const { text, at } = output?.since(j.readTo) ?? { text: "", at: 0 };
  const skipped = at - j.readTo;
  const n = fitting(text, maxTokens);
  j.readTo = at + n;
  return [
    ...(skipped ? [`[長すぎるため、${skipped.toLocaleString("en-US")} 文字は残していません]`] : []),
    text.slice(0, n).trimEnd() || "（新しい出力はありません）",
    `[${j.id}：${statusText(j)}${output && j.readTo < output.total ? "。まだ読んでいない出力があります。もう一度呼ぶと続きを読めます" : ""}]`,
  ].join("\n");
}

const toView = (j: Job): ToolJob => ({ id: j.id, command: j.command, cwd: j.cwd, status: j.status, ...(j.exitCode === undefined ? {} : { exitCode: j.exitCode }), startedAt: j.startedAt, ...(j.endedAt ? { endedAt: j.endedAt } : {}) });
const toDetail = (j: Job): ToolJob => ({ ...toView(j), output: j.run?.output.last(JOB_OUTPUT_CHARS) ?? "" });

/** コマンドの実行。囲いの中でだけ動かし、囲えないときは実行しない */
export function commandTools(o: CommandToolsOptions): ToolDriver {
  const sandbox = o.sandbox ?? new MxcSandbox();
  const protectedNow = () => (typeof o.protectedPaths === "function" ? o.protectedPaths() : o.protectedPaths);
  const settingsOptions = () => ({ workRoot: o.workRoot, protectedPaths: protectedNow(), skillsDir: o.skillsDir });
  const runnerOptions = () => ({ sandbox, protectedPaths: protectedNow(), skillsDir: o.skillsDir });
  /** 承認の判断では、スキルと共有の中ならどこでもよい。その Bot が触れるものかは、実行するときに確かめる */
  const anySkill = [o.skillsDir, o.sharedRoot].flatMap((p) => (p ? [p] : []));
  const running = new Map<Running, string>();
  const jobs = new JobStore();
  const reply = (text: string) => ({ content: [{ type: "text" as const, text }] });

  return {
    kind: KIND,
    label: "コマンドとファイル",
    description: "この Mac でコマンドを実行し、ファイルを読み書きする。触れる場所は Bot ごとに決めたフォルダだけ（macOS のみ）",
    multiple: false,
    // 登録のときに決めることがないので、使える OS なら最初から入れる。Bot ごとに選ぶまでは使えない
    system: process.platform === "darwin",
    // 実際の制限時間は、囲いの側で守る
    timeoutMs: (MAX_TIMEOUT_S + 30) * 1000,
    fields: [],
    parseConfig: () => ({}),
    discover: async () => {
      await sandbox.check();
      return [RUN, OUTPUT, STOP, ...FILE_TOOLS];
    },
    binding: {
      parse: async (raw, agentId) => ({ ...(await parseSettings(raw, agentId, settingsOptions())) }),
      secretNames: (s) => asSettings(s).env.flatMap((e) => (e.secret ? [e.name] : [])),
      describe: (tool, s) => (tool === RUN.name ? describeSettings(asSettings(s)) : FILE_TOOL_NAMES.includes(tool) ? describeFolders(asSettings(s)) : undefined),
      workDir: (s) => (typeof s.workDir === "string" ? s.workDir : undefined),
    },
    assess: (tool, raw, settings) => {
      if (tool !== RUN.name) return undefined;
      const s = asSettings(settings);
      const { command, cwd } = (raw ?? {}) as Record<string, unknown>;
      if (typeof command !== "string") return undefined;
      let at = "";
      try {
        at = resolveCwd(cwd, s, anySkill);
      } catch {
        // 場所の間違いは、実行するときに Bot に伝える
      }
      return assessCommand(command, at, s);
    },
    remember: {
      options: (tool, raw, settings) => {
        if (tool !== RUN.name) return undefined;
        const s = asSettings(settings);
        const { command, cwd } = raw as RunArgs;
        return rememberOptions(command, resolveCwd(cwd, s, anySkill), s);
      },
      apply: (settings, change) => {
        const next = applyChange(asSettings(settings), change as CommandChange);
        if (next.commands.length > MAX_RULES) throw invalid(`登録できるコマンドは ${MAX_RULES} 件までです。Bot の編集画面で減らしてください`);
        return { ...next };
      },
    },
    execute: async (_p, tool, raw, ctx) => {
      const jobId = (raw as { job_id?: unknown } | undefined)?.job_id;
      if (tool === OUTPUT.name && !jobId) {
        const list = jobs.own(ctx.agentId).map((j) => `- ${j.id}：${statusText(j)}、${j.startedAt} 開始、${j.command.replace(/\s+/g, " ").slice(0, 200)}`);
        return reply(list.join("\n") || "裏で動かしたコマンドはありません");
      }
      if (tool === OUTPUT.name || tool === STOP.name) {
        if (typeof jobId !== "string" || !jobs.own(ctx.agentId).some((j) => j.id === jobId)) throw invalid(`'${String(jobId)}' は見つかりません。古い記録は消えます。サーバーが再起動していれば、そのときに止まっています`);
        if (tool === STOP.name) await jobs.stop(ctx.agentId, jobId);
        return reply(readJob(jobs.get(ctx.agentId, jobId), Math.max(200, (ctx.maxResultTokens ?? DEFAULT_RESULT_TOKENS) - FRAME_TOKENS)));
      }
      if (FILE_TOOL_NAMES.includes(tool)) {
        const r = await executeFileTool(tool, raw, withShares(asSettings(ctx.settings), ctx.shares), ctx, { protectedPaths: protectedNow() });
        return typeof r === "string" ? reply(r) : r;
      }
      if (tool !== RUN.name) throw invalid(`'${tool}' という道具はありません`);
      const settings = withShares(asSettings(ctx.settings), ctx.shares);
      const args = parseRun(raw, settings, ctx.skills?.readPaths ?? []);
      if (args.background) {
        const job = await jobs.start(ctx.agentId, args, () =>
          startCommand({ ...args, settings, agentSecret: ctx.agentSecret, skills: ctx.skills, timeoutMs: BACKGROUND_MAX_MS }, runnerOptions()),
        );
        return reply(`裏で動かし始めました。job_id: ${job.id}`);
      }
      // 最初の出力は、開始を待っている間に届くことがある
      let started: Running | undefined;
      const p = await startCommand(
        {
          ...args,
          settings,
          agentSecret: ctx.agentSecret,
          skills: ctx.skills,
          timeoutMs: args.timeoutS * 1000,
          onOutput: () => started && ctx.onUpdate?.({ content: [{ type: "text", text: started.output.last(PROGRESS_CHARS) }] }),
        },
        runnerOptions(),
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
        return reply(`${p.output.text().trimEnd() || "（出力なし）"}\n${status}`);
      } finally {
        ctx.signal?.removeEventListener("abort", stop);
        running.delete(p);
      }
    },
    script: {
      tool: RUN.name,
      run: async (_p, { command, cwd, timeoutMs }, ctx) => {
        const settings = withShares(asSettings(ctx.settings), ctx.shares);
        const args = parseRun({ command, cwd, timeout_seconds: Math.ceil(timeoutMs / 1000) }, settings, ctx.skills?.readPaths ?? []);
        const out = { stdout: new OutputCapture(), stderr: new OutputCapture() };
        const p = await startCommand({ ...args, settings, agentSecret: ctx.agentSecret, skills: ctx.skills, timeoutMs, onChunk: (text, stream) => out[stream].push(text) }, runnerOptions());
        running.set(p, ctx.agentId);
        const stop = () => p.kill();
        ctx.signal.addEventListener("abort", stop, { once: true });
        if (ctx.signal.aborted) stop();
        try {
          const r = await p.done;
          return { exitCode: r.exitCode, timedOut: r.timedOut, stdout: out.stdout.text(), stderr: out.stderr.text() };
        } finally {
          ctx.signal.removeEventListener("abort", stop);
          running.delete(p);
        }
      },
    },
    releaseAgent: async (agentId) => {
      for (const [p, id] of running) if (id === agentId) p.kill();
      await jobs.stopAll(agentId);
    },
    jobs: {
      list: (agentId) => jobs.own(agentId).map(toView),
      get: (agentId, id) => toDetail(jobs.get(agentId, id)),
      stop: async (agentId, id) => toDetail(await jobs.stop(agentId, id)),
    },
    close: async () => {
      // 先に止めるよう頼み、残っても囲いごと終わらせる
      const stopped = jobs.stopAll();
      await sandbox.close();
      await stopped;
    },
  };
}

/** 使えるフォルダなど、Bot ごとに違うことを説明に足す。秘密の値は、名前だけを伝える */
function describeSettings(s: CommandSettings): string {
  return [
    `- 作業フォルダ（読み書きできる）: ${s.workDir}`,
    ...(s.writePaths.length ? [`- ほかに読み書きできるフォルダ: ${s.writePaths.join("、")}`] : []),
    ...(s.readPaths.length ? [`- 読むだけのフォルダ: ${s.readPaths.join("、")}`] : []),
    SHARED_NOTE,
    "- .env や鍵など、秘密が入っていそうなファイルは読めない",
    "- 一時ファイルは /tmp ではなく $TMPDIR に置く（実行ごとに消える）",
    `- ネットワーク: ${s.network ? "インターネットにつながる。localhost と LAN にはつながらない" : "つながらない"}`,
    ...(s.env.length ? [`- 設定済みの環境変数: ${s.env.map((e) => (e.secret ? `${e.name}（秘密。値を表示しない）` : e.name)).join("、")}`] : []),
  ].join("\n");
}
