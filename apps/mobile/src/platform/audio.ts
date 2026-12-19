// 受け取った音（声の試聴など）を鳴らす。キャッシュのファイルに書いて expo-audio で再生する
import { createAudioPlayer, type AudioPlayer } from "expo-audio";
import { File, Paths } from "expo-file-system";

let current: { player: AudioPlayer; file: File } | undefined;

/** 鳴っている音を止めて、再生の部品とファイルを片付ける */
export function stopAudio() {
  const c = current;
  current = undefined;
  if (!c) return;
  try {
    c.player.remove();
  } catch {}
  try {
    if (c.file.exists) c.file.delete();
  } catch {}
}

/** React Native の Blob は arrayBuffer() を持たないので、FileReader で読む */
function bytesOf(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === "function") return blob.arrayBuffer();
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as ArrayBuffer);
    r.onerror = () => reject(r.error ?? new Error("音声を読み込めませんでした"));
    r.readAsArrayBuffer(blob);
  });
}

/** 音を鳴らす。前の音は止める。鳴り終わったら片付ける */
export async function playAudio(data: Blob, ext = "wav") {
  stopAudio();
  const file = new File(Paths.cache, `play-${Date.now()}.${ext}`);
  await file.write(new Uint8Array(await bytesOf(data)));
  const player = createAudioPlayer(file.uri);
  const me = { player, file };
  current = me;
  player.addListener("playbackStatusUpdate", (s) => {
    if (s.didJustFinish && current === me) stopAudio();
  });
  player.play();
}
