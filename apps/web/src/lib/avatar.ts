import type { AgentProfile } from "./api";

const SIZE = 256;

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
function mainColor(px: Uint8ClampedArray): string {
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

/** API から画像だけ設定されたものに、画像に合わせた色を補う */
export async function withColors<T extends Pick<AgentProfile, "avatar">>(agents: T[]): Promise<T[]> {
  return Promise.all(
    agents.map(async (a) => {
      if (!a.avatar || a.avatar.color) return a;
      const { image } = a.avatar;
      const color = colors.get(image) ?? (await fetchColor(image).catch(() => undefined));
      if (color) colors.set(image, color);
      return { ...a, avatar: { image, color } };
    }),
  );
}
const colors = new Map<string, string>();
async function fetchColor(image: string): Promise<string> {
  const img = new Image();
  img.src = image;
  await img.decode();
  return mainColor(draw(img, img.naturalWidth, img.naturalHeight).getImageData(0, 0, SIZE, SIZE).data);
}

/** 真ん中を正方形に切り抜いて縮める */
function draw(src: CanvasImageSource, w: number, h: number): CanvasRenderingContext2D {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIZE;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff"; // 透明な部分
  ctx.fillRect(0, 0, SIZE, SIZE);
  const side = Math.min(w, h);
  ctx.drawImage(src, (w - side) / 2, (h - side) / 2, side, side, 0, 0, SIZE, SIZE);
  return ctx;
}

/** 画像を真ん中で正方形に切り抜き、アイコンの大きさに縮める */
export async function readAvatar(file: File): Promise<NonNullable<AgentProfile["avatar"]>> {
  const bmp = await createImageBitmap(file).catch(() => {
    throw new Error("この画像は読み込めませんでした。PNG か JPEG を選んでください");
  });
  const ctx = draw(bmp, bmp.width, bmp.height);
  bmp.close();
  return { image: ctx.canvas.toDataURL("image/jpeg", 0.88), color: mainColor(ctx.getImageData(0, 0, SIZE, SIZE).data) };
}
