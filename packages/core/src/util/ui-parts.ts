// 部品で作る画面：プラグインや道具が返した JSON を、画面に渡してよい形にそろえる
import type { CardActionRequest, MessageCard, UiActionResult, UiBlock, UiField, UiPage, UiTone } from "../domain/types.js";

export const PARTS_LIMITS = {
  /** 入れ子も含めた部品の数 */
  blocks: 200,
  /** 文字列 1 つの長さ */
  text: 10_000,
  /** 表の行・一覧の項目 */
  rows: 500,
  /** カードの入れ子の段数 */
  depth: 3,
  /** 表の列・ボタン・数値・入力欄など、横に並ぶもの */
  items: 50,
  /** 読み直しの間隔の下限（秒） */
  minRefresh: 5,
  maxRefresh: 86_400,
} as const;
/** 選択肢 1 つの長さ */
export const MAX_CHOICE_CHARS = 200;

const FIELD_TYPES = new Set<UiField["type"]>(["text", "url", "number", "boolean", "secret", "select", "list"]);
const TONES = new Set<UiTone>(["zinc", "green", "blue", "amber", "red"]);

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** 文字列でなければ undefined。長すぎれば切る */
function str(v: unknown, max: number = PARTS_LIMITS.text): string | undefined {
  if (typeof v === "number" || typeof v === "boolean") v = String(v);
  if (typeof v !== "string") return undefined;
  return v.length > max ? v.slice(0, max) : v;
}

function arr(v: unknown, max: number): unknown[] {
  return Array.isArray(v) ? v.slice(0, max) : [];
}

function pick<T extends string>(v: unknown, allowed: readonly T[]): T | undefined {
  return allowed.includes(v as T) ? (v as T) : undefined;
}

/** https: か data:image/ だけ */
export function isSafeImageUrl(url: string): boolean {
  if (/^data:image\/[a-z0-9.+-]+[;,]/i.test(url)) return true;
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

function field(v: unknown): UiField | undefined {
  if (!isObj(v)) return undefined;
  const name = str(v.name, 100);
  const label = str(v.label, 200);
  const type = v.type as UiField["type"];
  if (!name || !/^[A-Za-z0-9._-]+$/.test(name) || label === undefined || !FIELD_TYPES.has(type)) return undefined;
  const f: UiField = { name, label, type };
  if (v.multiline === true) f.multiline = true;
  if (v.required === true) f.required = true;
  const hint = str(v.hint, 1000);
  if (hint) f.hint = hint;
  if (type === "select") {
    f.options = arr(v.options, PARTS_LIMITS.rows).flatMap((o) => {
      if (!isObj(o)) return [];
      const value = str(o.value, 500);
      const label = str(o.label, 500);
      return value !== undefined && label !== undefined ? [{ value, label }] : [];
    });
  }
  if (isObj(v.when)) {
    const wf = str(v.when.field, 100);
    const wv = Array.isArray(v.when.value) ? v.when.value.flatMap((x) => str(x, 500) ?? []) : str(v.when.value, 500);
    if (wf && wv !== undefined) f.when = { field: wf, value: wv };
  }
  if (type !== "secret" && (typeof v.defaultValue === "string" || typeof v.defaultValue === "number" || typeof v.defaultValue === "boolean")) {
    f.defaultValue = typeof v.defaultValue === "string" ? str(v.defaultValue)! : v.defaultValue;
  }
  return f;
}

/** 入力欄の値。secret は返さない */
function formValues(v: unknown, fields: UiField[]): Record<string, unknown> | undefined {
  if (!isObj(v)) return undefined;
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    if (f.type === "secret" || !(f.name in v)) continue;
    const x = v[f.name];
    if (f.type === "list") out[f.name] = arr(x, PARTS_LIMITS.rows).flatMap((s) => str(s) ?? []);
    else if (f.type === "boolean") out[f.name] = x === true;
    else if (f.type === "number") {
      if (typeof x === "number" && Number.isFinite(x)) out[f.name] = x;
    } else {
      const s = str(x);
      if (s !== undefined) out[f.name] = s;
    }
  }
  return Object.keys(out).length ? out : undefined;
}

interface Budget {
  left: number;
  /** ユーザーの発言として送る選択肢を残すか */
  choices?: boolean;
  /** 会話のカードか */
  card?: boolean;
  /** これから保存するファイルの中身。部品の id は、保存するまで `new:<この並びの番号>` */
  files?: Uint8Array[];
}

const NEW_FILE = "new:";
/** まだ保存していないファイルなら、中身の並びの番号 */
export const newFileIndex = (id: string): number | undefined => (id.startsWith(NEW_FILE) ? Number(id.slice(NEW_FILE.length)) : undefined);

/** カードのファイルを書き換える。undefined を返したものは外す */
export async function mapCardFiles(blocks: UiBlock[], fn: (f: Extract<UiBlock, { type: "file" }>) => Promise<UiBlock | undefined>): Promise<UiBlock[]> {
  const out: UiBlock[] = [];
  for (const b of blocks) {
    const x = b.type === "file" ? await fn(b) : b.type === "card" ? { ...b, blocks: await mapCardFiles(b.blocks, fn) } : b;
    if (x) out.push(x);
  }
  return out;
}

function block(v: unknown, depth: number, budget: Budget): UiBlock | undefined {
  if (!isObj(v) || budget.left <= 0) return undefined;
  const one = (b: UiBlock): UiBlock => {
    budget.left--;
    return b;
  };
  switch (v.type) {
    case "text": {
      const text = str(v.text);
      if (text === undefined) return undefined;
      const style = pick(v.style, ["title", "body", "muted"] as const);
      return one({ type: "text", text, ...(style ? { style } : {}) });
    }
    case "markdown": {
      const text = str(v.text);
      return text === undefined ? undefined : one({ type: "markdown", text });
    }
    case "image": {
      const url = typeof v.url === "string" && v.url.length <= 2_000_000 ? v.url : undefined;
      if (!url || !isSafeImageUrl(url)) return undefined;
      const alt = str(v.alt, 500);
      return one({ type: "image", url, ...(alt ? { alt } : {}) });
    }
    case "file": {
      const name = str(v.name, 200)?.trim();
      if (!budget.card || !name) return undefined;
      const mimeType = typeof v.mimeType === "string" && /^[\w.+-]+\/[\w.+-]+$/.test(v.mimeType) ? v.mimeType.toLowerCase() : "application/octet-stream";
      if (typeof v.data === "string" && budget.files) {
        const data = Buffer.from(v.data, "base64");
        budget.files.push(data);
        return one({ type: "file", id: `${NEW_FILE}${budget.files.length - 1}`, name, mimeType, size: data.byteLength });
      }
      // もう保存してあるもの（書き換えのとき、元のカードから渡される）
      const id = str(v.id, 100);
      if (!id || newFileIndex(id) !== undefined) return undefined;
      return one({ type: "file", id, name, mimeType, ...(typeof v.size === "number" && v.size >= 0 ? { size: v.size } : {}) });
    }
    case "card": {
      if (depth > PARTS_LIMITS.depth) return undefined;
      budget.left--;
      const title = str(v.title, 500);
      return { type: "card", ...(title ? { title } : {}), blocks: blocks(v.blocks, depth + 1, budget) };
    }
    case "list": {
      const items = arr(v.items, PARTS_LIMITS.rows).flatMap((it) => {
        if (!isObj(it)) return [];
        const title = str(it.title, 1000);
        if (title === undefined) return [];
        const subtitle = str(it.subtitle, 2000);
        const action = str(it.action, 200);
        let badge: { text: string; tone?: UiTone } | undefined;
        if (isObj(it.badge)) {
          const text = str(it.badge.text, 100);
          const tone = TONES.has(it.badge.tone as UiTone) ? (it.badge.tone as UiTone) : undefined;
          if (text) badge = { text, ...(tone ? { tone } : {}) };
        }
        return [{ title, ...(subtitle ? { subtitle } : {}), ...(badge ? { badge } : {}), ...(action ? { action } : {}) }];
      });
      return one({ type: "list", items });
    }
    case "table": {
      const columns = arr(v.columns, PARTS_LIMITS.items).map((c) => str(c, 500) ?? "");
      const rows = arr(v.rows, PARTS_LIMITS.rows).flatMap((r) => (Array.isArray(r) ? [r.slice(0, PARTS_LIMITS.items).map((c) => str(c, 2000) ?? "")] : []));
      return one({ type: "table", columns, rows });
    }
    case "stats": {
      const items = arr(v.items, PARTS_LIMITS.items).flatMap((it) => {
        if (!isObj(it)) return [];
        const label = str(it.label, 200);
        const value = str(it.value, 200);
        return label !== undefined && value !== undefined ? [{ label, value }] : [];
      });
      return one({ type: "stats", items });
    }
    case "buttons": {
      const buttons = arr(v.buttons, PARTS_LIMITS.items).flatMap((b) => {
        if (!isObj(b)) return [];
        const label = str(b.label, 200);
        const action = str(b.action, 200);
        if (!label || !action) return [];
        const style = pick(b.style, ["primary", "secondary", "danger"] as const);
        const confirm = str(b.confirm, 1000);
        return [{ label, action, ...(style ? { style } : {}), ...(confirm ? { confirm } : {}) }];
      });
      return buttons.length ? one({ type: "buttons", buttons }) : undefined;
    }
    case "choices": {
      if (!budget.choices) return undefined;
      // 押すと文字がそのまま発言になるので、切り詰めずに捨てる
      const options = [...new Set(arr(v.options, PARTS_LIMITS.items).flatMap((o) => (typeof o === "string" && o.trim() && o.length <= MAX_CHOICE_CHARS ? [o.trim()] : [])))];
      if (!options.length) return undefined;
      const answer = pick(v.answer, options);
      return one({ type: "choices", options, ...(answer ? { answer } : {}), ...(answer || v.closed === true ? { closed: true as const } : {}) });
    }
    case "form": {
      const id = str(v.id, 100);
      if (!id || !isObj(v.submit)) return undefined;
      const label = str(v.submit.label, 200);
      const action = str(v.submit.action, 200);
      if (!label || !action) return undefined;
      const fields = arr(v.fields, PARTS_LIMITS.items).flatMap((f) => field(f) ?? []);
      const values = formValues(v.values, fields);
      return one({ type: "form", id, fields, ...(values ? { values } : {}), submit: { label, action } });
    }
    case "toggle": {
      const label = str(v.label, 500);
      const action = str(v.action, 200);
      if (label === undefined || !action) return undefined;
      return one({ type: "toggle", label, value: v.value === true, action });
    }
    case "toolAccess":
      // 会話のカードには出さない
      if (budget.card) return undefined;
      return one({ type: "toolAccess", ...(Array.isArray(v.tools) ? { tools: arr(v.tools, PARTS_LIMITS.rows).flatMap((x) => str(x, 200) ?? []) } : {}) });
    case "divider":
      return one({ type: "divider" });
    default:
      return undefined;
  }
}

function blocks(v: unknown, depth: number, budget: Budget): UiBlock[] {
  const out: UiBlock[] = [];
  for (const b of Array.isArray(v) ? v : []) {
    if (budget.left <= 0) break;
    const x = block(b, depth, budget);
    if (x) out.push(x);
  }
  return out;
}

/** 知らない部品は捨て、大きさを制限する。形が違えば例外 */
export function sanitizeUiPage(raw: unknown): UiActionResult {
  if (!isObj(raw) || !Array.isArray(raw.blocks)) throw new Error("画面は { blocks: [...] } の形で返してください");
  const title = str(raw.title, 200);
  const refresh = typeof raw.refreshSeconds === "number" && Number.isFinite(raw.refreshSeconds) ? Math.min(Math.max(Math.round(raw.refreshSeconds), PARTS_LIMITS.minRefresh), PARTS_LIMITS.maxRefresh) : undefined;
  let toast: UiActionResult["toast"];
  if (isObj(raw.toast)) {
    const text = str(raw.toast.text, 500);
    const kind = pick(raw.toast.kind, ["info", "error", "success"] as const);
    if (text) toast = { text, ...(kind ? { kind } : {}) };
  }
  const page: UiPage = { ...(title ? { title } : {}), blocks: blocks(raw.blocks, 1, { left: PARTS_LIMITS.blocks }), ...(refresh ? { refreshSeconds: refresh } : {}) };
  return { ...page, ...(toast ? { toast } : {}) };
}

/** 会話のカード 1 枚の JSON の長さ。画像 1 枚が入る大きさ */
const MAX_CARD_CHARS = 2_500_000;

/** 会話に添えるカードをそろえる。出せる部品がなければ例外。files を渡すと、付いてきたファイルの中身をそこに入れる */
export function sanitizeCard(raw: unknown, files?: Uint8Array[]): MessageCard {
  if (!isObj(raw) || !Array.isArray(raw.blocks)) throw new Error("カードは { blocks: [...] } の形で渡してください");
  const title = str(raw.title, 200);
  const card: MessageCard = { ...(title ? { title } : {}), blocks: blocks(raw.blocks, 1, { left: PARTS_LIMITS.blocks, choices: true, card: true, ...(files ? { files } : {}) }), ...(raw.waiting === true ? { waiting: true } : {}) };
  if (!card.blocks.length) throw new Error("カードに出せる部品がありません");
  if (JSON.stringify(card).length > MAX_CARD_CHARS) throw new Error("カードが大きすぎます");
  return card;
}

/** その操作のできる部品が、カードの中にあるか */
export function cardAccepts(blocks: UiBlock[], req: CardActionRequest): boolean {
  return blocks.some((b) => {
    if (b.type === "card") return cardAccepts(b.blocks, req);
    if ("say" in req) return b.type === "choices" && !b.closed && b.options.includes(req.say);
    if (b.type === "buttons") return b.buttons.some((x) => x.action === req.action);
    if (b.type === "list") return b.items.some((x) => x.action === req.action);
    if (b.type === "form") return b.submit.action === req.action;
    return b.type === "toggle" && b.action === req.action;
  });
}

const openChoices = (list: UiBlock[]): number => list.reduce((n, b) => n + (b.type === "card" ? openChoices(b.blocks) : b.type === "choices" && !b.closed ? 1 : 0), 0);
export const countOpenChoices = (card: MessageCard): number => openChoices(card.blocks);

/** カードの中の、option を持つ最初の質問にだけ答える。ほかの質問が残っていれば、まだ待つ。なければ undefined */
export function answerChoice(card: MessageCard, option: string): MessageCard | undefined {
  let found = false;
  const answer = (list: UiBlock[]): UiBlock[] =>
    list.map((b): UiBlock => {
      if (b.type === "card") return { ...b, blocks: answer(b.blocks) };
      if (found || b.type !== "choices" || b.closed || !b.options.includes(option)) return b;
      found = true;
      return { ...b, answer: option, closed: true };
    });
  const next = { ...card, blocks: answer(card.blocks) };
  if (!found) return undefined;
  if (!countOpenChoices(next)) delete next.waiting;
  return next;
}

/** 選択肢をすべて閉じたカード。text（ユーザーの発言）が選択肢のどれかなら、それを選んだことにする。開いた選択肢がなければ undefined */
export function closeChoices(card: MessageCard, text: string): MessageCard | undefined {
  let found = false;
  const close = (list: UiBlock[]): UiBlock[] =>
    list.map((b): UiBlock => {
      if (b.type === "card") return { ...b, blocks: close(b.blocks) };
      if (b.type !== "choices" || b.closed) return b;
      found = true;
      const answer = b.options.find((o) => o === text.trim());
      return { ...b, ...(answer ? { answer } : {}), closed: true };
    });
  const blocks = close(card.blocks);
  const { waiting: _, ...rest } = card;
  return found ? { ...rest, blocks } : undefined;
}
