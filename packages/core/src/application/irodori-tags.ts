import type { VoiceModelSummary } from "../domain/types.js";
import type { SpeechProbeResult } from "../ports/index.js";

/** Irodori-TTS v5 が公式にサポートする 7 種のスコープタグ */
export const IRODORI_SCOPED_TAGS = [
  "soft",
  "whisper",
  "slow",
  "fast",
  "forceful",
  "emphasis",
  "stress",
] as const;

export type IrodoriScopedTag = (typeof IRODORI_SCOPED_TAGS)[number];

const SCOPED_SET = new Set<string>(IRODORI_SCOPED_TAGS);

/** 文をまたいで引き継ぐべきスコープタグ（一語強調の emphasis/stress は文またぎで過剰になりやすいため除外） */
const CARRY_OVER_SCOPES = new Set<IrodoriScopedTag>(["soft", "whisper", "slow", "fast", "forceful"]);

/** `<soft>` や `<whisper>` は delivery tag の外側に置く（公式学習データの並び順） */
const OUTER_SCOPES = new Set<IrodoriScopedTag>(["soft", "whisper"]);

const SCOPED_TAG_RE = /<(\/?)(soft|whisper|slow|fast|forceful|emphasis|stress)>/gi;
const ANY_XML_TAG_RE = /<\/?([a-zA-Z][a-zA-Z0-9_-]*)\s*\/?>/g;
const FREE_FORM_TAG_RE = /\[([a-zA-Z][a-zA-Z0-9 ,'-]{1,80})\](?!\()/g;
const LOWERCASE_FREE_FORM_TAG_RE = /\[([a-z][a-zA-Z0-9 ,'-]{1,80})\](?!\()/g;

/**
 * 音声イベント（息継ぎ・間・笑い声など）を示すタグ語彙。
 * これに該当しない `[...]` は delivery tag（話し方・感情指定）として扱う。
 * 例外: `laughing through speech` は公式リファレンス上 delivery tag。
 */
const EVENT_TAG_KEYWORDS_RE =
  /\b(pause|breath|inhale|inhalation|exhale|exhalation|sigh|gasp|giggle|chuckle|laugh|laughing|cough|coughing|yawn|yawning|sniff|sniffle|sob|squeal|hum|hesitation|lip smack|gulp|throat clear|panting|kissing|moan|moaning|groan|whimper)\b/i;

export function isIrodoriEventTag(tagBody: string): boolean {
  const norm = tagBody.trim().toLowerCase();
  if (!norm) return false;
  if (norm === "laughing through speech") return false;
  return EVENT_TAG_KEYWORDS_RE.test(norm);
}

/** VoiceModelSummary が Irodori-TTS v5 系かどうかを判定する */
export function isIrodoriV5Model(
  model?: Pick<VoiceModelSummary, "id" | "name" | "architecture" | "version">,
): boolean {
  if (!model) return false;
  const arch = model.architecture?.trim().toLowerCase();
  const ver = model.version?.trim().toLowerCase();
  if (arch || ver) {
    if (arch && arch !== "irodori-tts") return false;
    if (ver) return /^v?5(?:\b|[._-]|$)/.test(ver);
  }
  const label = `${model.id ?? ""} ${model.name ?? ""}`;
  return /irodori/i.test(label) && /(?:^|[-_\s])v5(?:\b|[-_\s.]|$)/i.test(label);
}

/** SpeechProbeResult の TTS モデルが Irodori-TTS v5 系かどうかを判定する */
export function isIrodoriV5Probe(probe?: Pick<SpeechProbeResult, "connected" | "models" | "capabilities">): boolean {
  if (!probe?.connected) return false;
  if (typeof probe.capabilities?.irodoriV5Tags === "boolean") {
    return probe.capabilities.irodoriV5Tags;
  }
  return isIrodoriV5Model(probe.models?.tts);
}

/**
 * 画面表示・字幕向けに Irodori-TTS v5 のタグ（`[...]` と 7 種の `<tag>...</tag>`）を除去する。
 * Markdown のリンク `[text](url)` や日本語括弧 `[重要]` は触らない。
 * lowercaseOnly のときは、英小文字で始まる `[...]` だけをタグとみなす（`[OK]` `[Ctrl]` のような普通の文字を残す）。
 */
export function stripIrodoriTags(text: string, opts?: { stripTrailingIncomplete?: boolean; lowercaseOnly?: boolean }): string {
  let out = text
    .replace(SCOPED_TAG_RE, "")
    .replace(opts?.lowercaseOnly ? LOWERCASE_FREE_FORM_TAG_RE : FREE_FORM_TAG_RE, "");

  if (opts?.stripTrailingIncomplete) {
    // ストリーミング途中の開きかけ `[gentle, br` や `<soft` / `</whisper` をちらつかせない
    out = out
      .replace(/\[[a-zA-Z][a-zA-Z0-9 ,'-]{0,80}$/, "")
      .replace(/<\/?(?:s(?:o(?:f(?:t)?)?|l(?:o(?:w)?)?|t(?:r(?:e(?:s(?:s)?)?)?)?)?|w(?:h(?:i(?:s(?:p(?:e(?:r)?)?)?)?)?)?|f(?:a(?:s(?:t)?)?|o(?:r(?:c(?:e(?:f(?:u(?:l)?)?)?)?)?)?)?|e(?:m(?:p(?:h(?:a(?:s(?:i(?:s)?)?)?)?)?)?)?)?$/i, "");
  }

  return out
    .replace(/[ \t]{2,}/g, " ")
    .replace(/^[ \t]+/gm, "")
    .replace(/[ \t]+([。、！？!?])/g, "$1")
    .trim();
}

/**
 * Irodori-TTS v5 向けにテキスト内のタグを正規化・サニタイズする。
 * - `[...]` は小文字英語に正規化（日本語や空の括弧は除去）
 * - 7 種のスコープタグ以外は除去
 * - 未閉鎖／対応外のスコープタグを自動で閉じる・捨てる
 */
export function sanitizeIrodoriSpeechText(raw: string): string {
  // 1. 不正な XML 風タグ（7 種以外）を除去し、許可 7 種は小文字に統一
  let text = raw.replace(ANY_XML_TAG_RE, (match, name: string) => {
    const lower = name.toLowerCase();
    if (!SCOPED_SET.has(lower)) return "";
    return match.startsWith("</") ? `</${lower}>` : `<${lower}>`;
  });

  // 2. `[...]` タグを正規化（ASCII 英語小文字のみ残す）
  text = text.replace(FREE_FORM_TAG_RE, (_m, body: string) => {
    const norm = body.trim().toLowerCase().replace(/\s+/g, " ");
    return norm ? `[${norm}]` : "";
  });

  // 3. スコープタグの開閉バランスを保証
  const stack: IrodoriScopedTag[] = [];
  let balanced = "";
  let lastIdx = 0;
  SCOPED_TAG_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SCOPED_TAG_RE.exec(text)) !== null) {
    balanced += text.slice(lastIdx, m.index);
    const isClose = m[1] === "/";
    const tag = m[2]!.toLowerCase() as IrodoriScopedTag;
    if (!isClose) {
      if (!stack.includes(tag)) {
        stack.push(tag);
        balanced += `<${tag}>`;
      }
    } else {
      const pos = stack.lastIndexOf(tag);
      if (pos >= 0) {
        // 内側に未閉鎖のタグがあれば先に閉じてから対象を閉じる
        while (stack.length > pos) {
          const popped = stack.pop()!;
          balanced += `</${popped}>`;
        }
      }
    }
    lastIdx = m.index + m[0].length;
  }
  balanced += text.slice(lastIdx);
  while (stack.length > 0) {
    const popped = stack.pop()!;
    balanced += `</${popped}>`;
  }

  return balanced.replace(/[ \t]{2,}/g, " ").trim();
}

export interface IrodoriTurnState {
  /** 現在開いている引き継ぎ対象スコープタグ（外側から内側へ） */
  openScopes: IrodoriScopedTag[];
  /** 直近の delivery tag（例: "[gentle, reassuring]"） */
  deliveryTag?: string;
}

export function createIrodoriTurnState(): IrodoriTurnState {
  return { openScopes: [] };
}

/**
 * 1 セグメントを解析し、前セグメントから引き継ぐべきスコープタグ・delivery tag を補完した
 * Irodori v5 用テキストを返しつつ、次セグメントへ渡す状態を更新する。
 */
export function applyIrodoriTurnState(rawSegment: string, state: IrodoriTurnState): string {
  const prevScopes = [...state.openScopes];
  const prevDelivery = state.deliveryTag;

  // セグメント内のタグ遷移を走査して次セグメント用の state を更新
  const tokenRe = /<(\/?)(soft|whisper|slow|fast|forceful|emphasis|stress)>|\[([a-zA-Z][a-zA-Z0-9 ,'-]{1,80})\](?!\()/gi;
  const nextScopes = [...prevScopes];
  let nextDelivery = prevDelivery;
  let segmentStartsWithDelivery = false;
  let sawSpokenBeforeTag = false;
  let lastPos = 0;

  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(rawSegment)) !== null) {
    const between = rawSegment.slice(lastPos, m.index);
    if (/[\p{L}\p{N}]/u.test(between)) {
      sawSpokenBeforeTag = true;
    }
    if (m[2]) {
      const isClose = m[1] === "/";
      const tag = m[2].toLowerCase() as IrodoriScopedTag;
      if (!isClose) {
        if (CARRY_OVER_SCOPES.has(tag) && !nextScopes.includes(tag)) {
          nextScopes.push(tag);
        }
      } else {
        const idx = nextScopes.lastIndexOf(tag);
        if (idx >= 0) nextScopes.splice(idx, 1);
      }
    } else if (m[3]) {
      const norm = m[3].trim().toLowerCase().replace(/\s+/g, " ");
      if (norm && !isIrodoriEventTag(norm)) {
        nextDelivery = `[${norm}]`;
        if (!sawSpokenBeforeTag) segmentStartsWithDelivery = true;
      }
    }
    lastPos = m.index + m[0].length;
  }

  state.openScopes = nextScopes;
  state.deliveryTag = nextDelivery;

  // 実発話文字がなければそのまま返す（後段でスキップされる）
  if (!/[\p{L}\p{N}]/u.test(stripIrodoriTags(rawSegment))) {
    return rawSegment;
  }

  let seg = rawSegment.trim();

  // 先頭のイベントタグ（例: [soft breathy giggle]）を一時的に取り出しておき、
  // <soft>/<whisper> の外側に保てるようにする
  const leadingEvents: string[] = [];
  while (true) {
    const evMatch = seg.match(/^\[([a-zA-Z][a-zA-Z0-9 ,'-]{1,80})\](?!\()\s*/);
    if (!evMatch) break;
    const body = evMatch[1]!.trim().toLowerCase().replace(/\s+/g, " ");
    if (!isIrodoriEventTag(body)) break;
    leadingEvents.push(`[${body}]`);
    seg = seg.slice(evMatch[0].length);
  }

  const outerScopes = prevScopes.filter((s) => OUTER_SCOPES.has(s));
  const innerScopes = prevScopes.filter((s) => !OUTER_SCOPES.has(s));
  const deliveryPrefix = !segmentStartsWithDelivery && prevDelivery ? prevDelivery : "";

  // 公式学習データの並び順:
  // [leading events]<soft><whisper>[delivery]<slow|fast|forceful>...body...
  const prefix = [
    ...leadingEvents,
    ...outerScopes.map((s) => `<${s}>`),
    deliveryPrefix,
    ...innerScopes.map((s) => `<${s}>`),
  ].join("");

  return sanitizeIrodoriSpeechText(prefix + seg);
}
