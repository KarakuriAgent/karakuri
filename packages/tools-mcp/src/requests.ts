// サーバーからの頼みごと（質問・モデルの利用）を、core の形に直して答える
import type { CreateMessageRequestParams, CreateMessageResult, ElicitRequestFormParams, ElicitRequestURLParams, ElicitResult } from "@modelcontextprotocol/client";
import type { ModelRequest, QuestionField, QuestionRequest, ToolContext } from "@karakuri/core";
import { Declined, NeedsInput } from "./failures.js";

/** taskId は、長く続く処理の分のとき */
export type Asker = Pick<ToolContext, "ask" | "generate"> & { taskId?: string };

const MAX_FIELDS = 50;

export async function elicit(by: Asker, p: ElicitRequestFormParams | ElicitRequestURLParams, signal?: AbortSignal): Promise<ElicitResult> {
  if (!by.ask) throw new NeedsInput();
  const q: QuestionRequest = p.mode === "url" ? { type: "url", message: p.message, url: p.url } : { type: "form", message: p.message, fields: toFields(p) };
  const a = await by.ask(q, signal);
  return a.action === "accept" && q.type === "form" ? { action: "accept", content: (a.values ?? {}) as NonNullable<ElicitResult["content"]> } : { action: a.action };
}

export async function sample(by: Asker, p: CreateMessageRequestParams, signal?: AbortSignal): Promise<CreateMessageResult> {
  if (!by.generate) throw new NeedsInput();
  const r = await by.generate(toModelRequest(p), signal);
  if (!r) throw new Declined();
  return { role: "assistant", content: { type: "text", text: r.text }, model: r.model, stopReason: r.truncated ? "maxTokens" : "endTurn" };
}

function toModelRequest(p: CreateMessageRequestParams): ModelRequest {
  return {
    ...(p.systemPrompt ? { system: p.systemPrompt } : {}),
    maxTokens: p.maxTokens,
    messages: p.messages.map((m) => {
      const blocks = Array.isArray(m.content) ? m.content : [m.content];
      // 一部だけを渡すと、答えの意味が変わる
      if (blocks.some((b) => b.type !== "text" && b.type !== "image")) throw new NeedsInput();
      const images = blocks.flatMap((b) => (b.type === "image" ? [{ mimeType: b.mimeType, data: b.data }] : []));
      return { role: m.role, text: blocks.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n"), ...(images.length ? { images } : {}) };
    }),
  };
}

type Raw = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const num = (v: unknown) => (typeof v === "number" ? v : undefined);
const FORMATS = ["email", "uri", "date", "date-time"] as const;

/** enum・enumNames・oneOf・anyOf のどれかで書かれた候補 */
function optionsOf(s: Raw): { value: string; label: string }[] | undefined {
  const titled = s.oneOf ?? s.anyOf;
  if (Array.isArray(titled)) return titled.map((o: Raw) => ({ value: String(o.const), label: str(o.title) || String(o.const) }));
  if (!Array.isArray(s.enum)) return undefined;
  const names = Array.isArray(s.enumNames) ? s.enumNames : [];
  return s.enum.map((v, i) => ({ value: String(v), label: str(names[i]) || String(v) }));
}

const defined = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

function toFields(p: ElicitRequestFormParams): QuestionField[] {
  const schema = p.requestedSchema as { properties?: Record<string, Raw>; required?: string[] };
  const entries = Object.entries(schema.properties ?? {});
  if (entries.length > MAX_FIELDS) throw new NeedsInput();
  return entries.flatMap(([name, s]): QuestionField[] => {
    const base = { name, label: str(s.title) || name, description: str(s.description), required: schema.required?.includes(name) ?? false };
    const options = optionsOf(s);
    if (s.type === "string" && options) return [defined({ ...base, type: "select" as const, options, default: str(s.default) })];
    if (s.type === "string") {
      const format = FORMATS.find((f) => f === s.format);
      return [defined({ ...base, type: "text" as const, format, minLength: num(s.minLength), maxLength: num(s.maxLength), default: str(s.default) })];
    }
    if (s.type === "number" || s.type === "integer") {
      return [defined({ ...base, type: "number" as const, integer: s.type === "integer", min: num(s.minimum), max: num(s.maximum), default: num(s.default) })];
    }
    if (s.type === "boolean") return [defined({ ...base, type: "boolean" as const, default: typeof s.default === "boolean" ? s.default : undefined })];
    const items = s.type === "array" ? optionsOf((s.items ?? {}) as Raw) : undefined;
    if (items) {
      const preset = Array.isArray(s.default) ? s.default.filter((v): v is string => typeof v === "string") : undefined;
      return [defined({ ...base, type: "multi" as const, options: items, minItems: num(s.minItems), maxItems: num(s.maxItems), default: preset })];
    }
    if (base.required) throw new NeedsInput();
    return [];
  });
}
