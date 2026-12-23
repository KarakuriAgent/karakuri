import { homedir } from "node:os";
import { join } from "node:path";
import { invalid, type ToolDefinition, type ToolDriver } from "@karakuri/core";
import { agy } from "./agy.js";
import { codex } from "./codex.js";
import { ASPECTS, EXTENSIONS, type Aspect, type ImageEnv, type ImageSource, type Picture } from "./common.js";
import { gemini } from "./gemini.js";
import { openai } from "./openai.js";

export type { ImageEnv } from "./common.js";

/** 提供元。増やすときは、ここに 1 つ足す */
const SOURCES: ImageSource[] = [agy, codex, gemini, openai];
const MAX_PROMPT = 4_000;
const MAX_REFERENCES = 4;
const IMAGES = new Set(Object.keys(EXTENSIONS));

const GENERATE: ToolDefinition = {
  name: "generate_image",
  label: "画像の生成",
  defaultAction: "allow",
  description:
    "画像を 1 枚作り、ユーザーの画面に出す。あなたには画像は見えず、結果は ID だけ。会話にある画像を元にするとき（前に作った画像を直す、ユーザーが送った画像を参考にするなど）は、その ID を references に入れて、どう使うか・どう変えるかを prompt に書く。",
  inputSchema: {
    type: "object",
    properties: {
      prompt: { type: "string", description: "作る画像の説明。被写体・構図・画風・色を具体的に。画像に文字を入れるなら、その文言も" },
      aspect: { type: "string", enum: [...ASPECTS], description: "縦横の比。省略時は 1:1" },
      references: { type: "array", items: { type: "string" }, maxItems: MAX_REFERENCES, description: "元にする画像の ID。送られた画像は <attachment> の id、道具の画像は結果に書かれた ID" },
    },
    required: ["prompt"],
  },
};

const sourceOf = (config: Record<string, unknown>) => {
  const s = SOURCES.find((x) => x.id === config.source);
  if (!s) throw invalid("画像の提供元を選んでください");
  return s;
};

const stamp = (d: Date) => d.toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");

/** 画像の生成。提供元ごとに登録し、Bot ごとに選ぶ */
export function imageTools(o: Partial<ImageEnv> = {}): ToolDriver {
  const env: ImageEnv = {
    openaiUrl: o.openaiUrl ?? "https://api.openai.com/v1",
    geminiUrl: o.geminiUrl ?? "https://generativelanguage.googleapis.com",
    agyBrainDir: o.agyBrainDir ?? join(homedir(), ".gemini", "antigravity-cli", "brain"),
    codexHome: o.codexHome ?? process.env.CODEX_HOME ?? join(homedir(), ".codex"),
    extraPath: o.extraPath ?? [],
  };
  return {
    kind: "image",
    needsAgent: true,
    label: "画像の生成",
    description: "説明から画像を作り、会話に出す。Antigravity CLI・Codex CLI のサブスクか、Gemini・OpenAI の API を使う",
    multiple: true,
    // CLI は 1 枚に 30 秒ほどかかり、混んでいると数分になる
    timeoutMs: 300_000,
    discoverTimeoutMs: 30_000,
    fields: [
      { name: "source", label: "提供元", type: "select", required: true, options: SOURCES.map((s) => ({ value: s.id, label: s.label })) },
      ...SOURCES.flatMap((s) => s.fields.map((f) => ({ ...f, when: { field: "source", value: s.id } }))),
    ],
    parseConfig: (raw) => {
      const s = sourceOf(raw);
      return { source: s.id, ...s.parseConfig(raw) };
    },
    discover: async (p, signal) => {
      await sourceOf(p.config).check(p, env, signal);
      return [GENERATE];
    },
    execute: async (p, tool, raw, ctx) => {
      if (tool !== GENERATE.name) throw invalid(`'${tool}' という道具はありません`);
      const args = (raw ?? {}) as Record<string, unknown>;
      const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
      if (!prompt) throw invalid("prompt に、作る画像の説明を書いてください");
      if (prompt.length > MAX_PROMPT) throw invalid(`prompt は ${MAX_PROMPT} 文字までにしてください`);
      const aspect = (args.aspect ?? "1:1") as Aspect;
      if (!ASPECTS.includes(aspect)) throw invalid(`aspect は ${ASPECTS.join(" / ")} のどれかにしてください`);
      const ids = args.references ?? [];
      if (!Array.isArray(ids) || ids.some((x) => typeof x !== "string")) throw invalid("references は画像の ID の配列で指定してください");
      if (ids.length > MAX_REFERENCES) throw invalid(`references は ${MAX_REFERENCES} 個までにしてください`);
      const references: Picture[] = [];
      for (const id of ids as string[]) {
        const f = await ctx.file?.(id);
        if (!f || !IMAGES.has(f.mimeType)) throw invalid(`画像 '${id}' が見つかりません。この会話にある PNG・JPEG・WebP・GIF の画像の ID だけを使えます`);
        references.push({ mimeType: f.mimeType, data: f.data });
      }
      const s = sourceOf(p.config);
      const out = await s.generate(p, { prompt, aspect, references }, env, ctx.signal ?? new AbortController().signal);
      const name = `image-${stamp(new Date())}`;
      return {
        content: [{ type: "text", text: [`画像を ${out.images.length} 枚作りました（${s.label}）。`, out.note].filter(Boolean).join("\n") }],
        files: out.images.map((x, i) => ({ name: `${name}${out.images.length > 1 ? `-${i + 1}` : ""}.${EXTENSIONS[x.mimeType] ?? "png"}`, mimeType: x.mimeType, data: x.data })),
      };
    },
  };
}
