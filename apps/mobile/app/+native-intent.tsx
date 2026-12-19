// ブラウザでのログインから戻るときの app.karakuri.mobile:/oauth?code=... は、
// expo-web-browser が受け取って処理する。画面の切り替え先ではないので、
// Expo Router には今の画面のまま動かないように伝える。
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string | null {
  try {
    if (/^(app\.karakuri\.mobile:\/*)?\/?(oauth|tools-login)\b/.test(path)) return initial ? "/" : null;
    // 共有メニューから（expo-share-intent）。中身は ShareIntentProvider が受け取る
    if (path.includes("dataUrl=")) return "/share";
  } catch {
    // 失敗しても、そのままの行き先にする
  }
  return path;
}
