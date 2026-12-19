// Bot のアイコンの色（純粋関数のみ）。画像の読み込みは環境ごとに行う
import type { AgentProfile } from "./api";

/** 白い文字が読める明るさの HSL を #rrggbb にする */
function hex(h: number, s: number, l: number): string {
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const v = l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(v * 255).toString(16).padStart(2, "0");
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

const DEFAULTS = [22, 0, 340, 300, 265, 235, 210, 185, 155, 90].map((h) => hex(h, 0.42, 0.36));

/** エージェントの色。画像があればその色、なければ ID から決める（名前を変えても変わらない） */
export function accentOf(agent: Pick<AgentProfile, "id" | "avatar"> | undefined): string {
  const color = agent?.avatar?.color;
  if (color) return color;
  let h = 0;
  for (const c of agent?.id ?? "") h = (h * 31 + c.codePointAt(0)!) >>> 0;
  return DEFAULTS[h % DEFAULTS.length]!;
}

/** 画像でいちばん目立つ色合い。白・黒・灰色はほぼ数えない */
export function mainColor(px: Uint8ClampedArray): string {
  const bins = new Array<number>(24).fill(0);
  for (let i = 0; i < px.length; i += 16) {
    const [r, g, b] = [px[i]! / 255, px[i + 1]! / 255, px[i + 2]! / 255];
    const max = Math.max(r, g, b);
    const d = max - Math.min(r, g, b);
    if (d < 0.12) continue;
    const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    bins[Math.floor(h * 4) % 24]! += d;
  }
  const best = Math.max(...bins);
  if (best < px.length / 16 / 100) return hex(0, 0, 0.35); // ほぼ無彩色
  return hex(bins.indexOf(best) * 15 + 7.5, 0.48, 0.36);
}

/** API から画像だけ設定されたものに、画像に合わせた色を補う。colorOf は環境ごとの画像の読み込み */
export async function withColors<T extends Pick<AgentProfile, "avatar">>(agents: T[], colorOf?: (image: string) => Promise<string | undefined>): Promise<T[]> {
  if (!colorOf) return agents;
  return Promise.all(
    agents.map(async (a) => {
      if (!a.avatar || a.avatar.color) return a;
      const { image } = a.avatar;
      const color = colors.get(image) ?? (await colorOf(image).catch(() => undefined));
      if (color) colors.set(image, color);
      return { ...a, avatar: { image, color } };
    }),
  );
}
const colors = new Map<string, string>();
