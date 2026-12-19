// 画像を送れる大きさに縮める（共有メニュー・Bot のアイコン）
import { manipulateAsync, SaveFormat } from "expo-image-manipulator";

/** 長い辺を max までに縮めて、JPEG の base64 にする。小さければ縮めない */
export async function shrink(uri: string, max: number, quality = 0.8): Promise<{ mimeType: string; data: string }> {
  const info = await manipulateAsync(uri, []);
  const long = Math.max(info.width, info.height);
  const resize = long > max ? [{ resize: info.width >= info.height ? { width: max } : { height: max } }] : [];
  const r = await manipulateAsync(uri, resize, { compress: quality, format: SaveFormat.JPEG, base64: true });
  if (!r.base64) throw new Error("画像を読み込めませんでした");
  return { mimeType: "image/jpeg", data: r.base64 };
}
