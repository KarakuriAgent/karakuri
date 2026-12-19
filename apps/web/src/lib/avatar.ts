import type { AgentProfile } from "./api";
import { mainColor } from "@karakuri/client";

export { accentOf } from "@karakuri/client";

const SIZE = 256;

/** 画像を読み込み、いちばん目立つ色を求める（ClientPlatform の avatarColor） */
export async function avatarColor(image: string): Promise<string> {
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
