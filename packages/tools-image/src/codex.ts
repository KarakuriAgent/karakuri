// Codex CLI の組み込みの画像生成（image_gen）。ChatGPT の有料プランの枠を使う
import { readFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { invalid, upstream } from "@karakuri/core";
import { EXTENSIONS, instruction, str, type ImageSource } from "./common.js";
import { newImages, readInside } from "./files.js";
import { run, tail } from "./process.js";

const LABEL = "codex";
const commandOf = (config: Record<string, unknown>) => str(config.codexCommand) || "codex";

/** JSON のどこかにある、保存した画像のパス（ImageGenerationItem の saved_path） */
function savedPaths(v: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 8 || !v || typeof v !== "object") return out;
  for (const [k, x] of Object.entries(v)) {
    if ((k === "saved_path" || k === "savedPath") && typeof x === "string") out.push(x);
    else savedPaths(x, out, depth + 1);
  }
  return out;
}

/** ChatGPT のプラン。分からなければ undefined */
async function plan(home: string): Promise<string | undefined> {
  try {
    const auth = JSON.parse(await readFile(join(home, "auth.json"), "utf8"));
    const token = str(auth?.tokens?.id_token).split(".")[1];
    if (!token) return undefined;
    const claims = JSON.parse(Buffer.from(token, "base64url").toString("utf8"));
    return str(claims?.["https://api.openai.com/auth"]?.chatgpt_plan_type) || undefined;
  } catch {
    return undefined;
  }
}

export const codex: ImageSource = {
  id: "codex",
  label: "Codex CLI（ChatGPT のプラン）",
  fields: [
    { name: "codexCommand", label: "codex のコマンド", type: "text", hint: "空なら codex。見つからないときはフルパスで。先に codex login で ChatGPT にログインしておいてください（Plus 以上のプランが必要です）" },
    { name: "codexModel", label: "モデル", type: "text", hint: "空なら codex の既定。画像を作る道具を呼ぶモデルで、画像のモデルではありません" },
  ],
  parseConfig: (raw) => ({ codexCommand: commandOf(raw), ...(str(raw.codexModel) ? { codexModel: str(raw.codexModel) } : {}) }),
  check: async (p, env, signal) => {
    const r = await run(LABEL, commandOf(p.config), ["login", "status"], { cwd: tmpdir(), extraPath: env.extraPath, signal });
    if (r.code !== 0) throw invalid(`codex にログインしていません。codex login でログインしてください${r.stderr ? `（${tail(r.stderr, 200)}）` : ""}`);
    if (!/chatgpt/i.test(r.stdout + r.stderr)) throw invalid("codex が API キーでログインしています。組み込みの画像生成には、ChatGPT でのログイン（codex login）が必要です");
    if ((await plan(env.codexHome)) === "free") throw invalid("ChatGPT の Free プランでは、Codex で画像を作れません。Plus 以上のプランが必要です");
  },
  generate: async (p, req, env, signal) => {
    const dir = await mkdtemp(join(tmpdir(), "karakuri-codex-"));
    const since = Date.now();
    try {
      const refs = await Promise.all(
        req.references.map(async (x, i) => {
          const path = join(dir, `reference-${i + 1}.${EXTENSIONS[x.mimeType] ?? "png"}`);
          await writeFile(path, x.data);
          return path;
        }),
      );
      const model = str(p.config.codexModel);
      let thread = "";
      let failed = "";
      let said = "";
      const paths: string[] = [];
      const r = await run(
        LABEL,
        commandOf(p.config),
        // 指示は標準入力から。-i は後ろの値をすべて取るので、最後に置く
        ["exec", "--json", "--skip-git-repo-check", "--sandbox", "read-only", "--enable", "image_generation", "-C", dir, ...(model ? ["-m", model] : []), "-", ...refs.flatMap((f) => ["-i", f])],
        {
          cwd: dir,
          extraPath: env.extraPath,
          signal,
          stdin: instruction(req, "built-in image_gen tool (not a script or the CLI fallback)"),
          onLine: (line) => {
            let e: any;
            try {
              e = JSON.parse(line);
            } catch {
              return;
            }
            if (e?.type === "thread.started") thread = str(e.thread_id);
            if (e?.type === "turn.failed") failed = str(e.error?.message);
            if (e?.type === "error") failed ||= str(e.message);
            if (e?.item?.type === "agent_message") said = str(e.item.text);
            paths.push(...savedPaths(e));
          },
        },
      );
      const root = join(env.codexHome, "generated_images");
      // 見つからなければ、この会話のフォルダにできたものを探す
      if (!paths.length && thread) paths.push(...(await newImages(root, since)).filter((x) => x.includes(thread)));
      const images = (await Promise.all([...new Set(paths)].map((x) => readInside(root, x)))).filter((x) => !!x);
      if (!images.length) {
        const why = failed || said || (r.code !== 0 ? r.stderr : "");
        if (/image.*(not available|unavailable)|isn.t available/i.test(why)) throw upstream(`codex で画像を作れませんでした。ChatGPT の Plus 以上のプランが必要です${why ? `（${tail(why, 300)}）` : ""}`);
        throw upstream(`codex が画像を作りませんでした${why ? `: ${tail(why)}` : r.code !== 0 ? `（終了コード ${r.code}）` : ""}`);
      }
      return { images: images.slice(-1) };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
};
