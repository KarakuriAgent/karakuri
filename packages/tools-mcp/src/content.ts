// サーバーから返ってきたものを、モデルに渡す形にする
import type { CallToolResult, ContentBlock, GetPromptResult, ReadResourceResult } from "@modelcontextprotocol/client";
import { externalText, type ToolPromptResult, type ToolResult } from "@karakuri/core";

type Part = ToolResult["content"][number];
type Image = Extract<Part, { type: "image" }>;

/** モデルが読める画像 */
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

const isImage = (mimeType?: string): mimeType is string => !!mimeType && IMAGE_TYPES.has(mimeType.toLowerCase());
const size = (base64: string) => `${Math.ceil((base64.length * 3) / 4 / 1024).toLocaleString("en-US")} KB`;

type Contents = ReadResourceResult["contents"][number];

function resource(r: Contents): { text?: string; image?: Image } {
  if ("text" in r && typeof r.text === "string") return { text: r.text };
  const blob = "blob" in r && typeof r.blob === "string" ? r.blob : "";
  if (isImage(r.mimeType)) return { image: { type: "image", mimeType: r.mimeType, data: blob } };
  return { text: `[${r.mimeType ?? "種類の分からないファイル"}（${size(blob)}）は読めません: ${r.uri}]` };
}

function block(c: ContentBlock): { text?: string; image?: Image } {
  switch (c.type) {
    case "text":
      return { text: c.text };
    case "image":
      return isImage(c.mimeType) ? { image: { type: "image", mimeType: c.mimeType, data: c.data } } : { text: `[${c.mimeType} の画像は読めません]` };
    case "audio":
      return { text: "[音声は読めません]" };
    case "resource_link":
      return { text: `[リソース: ${c.title ?? c.name} ${c.uri}]` };
    case "resource":
      return resource(c.resource);
    default:
      return { text: "[対応していない形式の内容です]" };
  }
}

const join = (parts: { text?: string; image?: Image }[], isError = false): ToolResult => {
  const text = parts.flatMap((p) => (p.text ? [p.text] : [])).join("\n\n");
  const images = parts.flatMap((p) => (p.image ? [p.image] : []));
  const body: Part[] = text ? [{ type: "text", text: externalText(text) }] : images.length ? [] : [{ type: "text", text: isError ? "失敗しました（理由は返ってきませんでした）" : "終わりました（返ってきた内容はありません）" }];
  return { content: [...body, ...images], ...(isError ? { isError: true } : {}) };
};

export function fromCall(r: CallToolResult): ToolResult {
  const parts = (r.content ?? []).map(block);
  if (!parts.some((p) => p.text || p.image) && r.structuredContent !== undefined) parts.push({ text: JSON.stringify(r.structuredContent) });
  return join(parts, r.isError === true);
}

/** 定型文。ユーザーが読んで、自分の発言として送る。複数あれば、誰の発言かを付ける */
export function fromPrompt(r: GetPromptResult): ToolPromptResult {
  const many = r.messages.length > 1;
  const parts = r.messages.map((m) => ({ who: m.role === "assistant" ? "アシスタント" : "ユーザー", ...block(m.content) }));
  return {
    text: parts.flatMap((p) => (p.text ? [many ? `${p.who}：${p.text}` : p.text] : [])).join("\n\n"),
    images: parts.flatMap((p) => (p.image ? [{ mimeType: p.image.mimeType, data: p.image.data }] : [])),
  };
}

export const fromResource = (r: ReadResourceResult): ToolResult => join(r.contents.map(resource));
