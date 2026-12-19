// 設定の画面の入力の扱い。Web とアプリで同じにする

/** list の項目から空の行を除く */
export function withoutBlankLines(fields: { name: string; type: string }[], values: Record<string, unknown>): Record<string, unknown> {
  const out = { ...values };
  for (const f of fields) if (f.type === "list" && Array.isArray(out[f.name])) out[f.name] = (out[f.name] as string[]).filter((x) => x.trim() !== "");
  return out;
}

/** 空文字は undefined、それ以外は数値に */
export const numOrUndef = (v: string) => (v.trim() === "" ? undefined : Number(v));
