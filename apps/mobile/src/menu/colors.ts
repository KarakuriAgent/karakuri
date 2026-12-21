// 左メニューの色。Web の chat/Sidebar.tsx のスマホでの色（zinc）をそのまま移したもの
import { useColorScheme } from "react-native";

const light = {
  /** メニューの地。bg-zinc-200 */
  bg: "#e4e4e7",
  /** 選んでいる行。bg-zinc-300/70 */
  active: "#d4d4d8b3",
  /** 押している行。bg-zinc-200/50 */
  press: "#e4e4e780",
  /** グループなどのボタンを押しているとき。bg-zinc-200/60 */
  pressButton: "#e4e4e799",
  /** 選んでいない行の字。text-zinc-700 */
  item: "#3f3f46",
  /** 「戻る」の字。text-zinc-600 */
  back: "#52525b",
  /** 見出しや控えめな字。text-zinc-500 */
  muted: "#71717a",
  /** 右向きの矢印と実行中の印。text-zinc-400 */
  faint: "#a1a1aa",
  /** 区切り線。border-zinc-300 */
  line: "#d4d4d8",
  /** 下の丸いボタンと検索。bg-zinc-300/60 */
  round: "#d4d4d899",
  roundPress: "#d4d4d8",
  /** 止めるボタン。text-red-600 */
  stop: "#dc2626",
  /** ずらした画面に重ねる幕。bg-white/40 */
  scrim: "#ffffff66",
  /** チャットの「…」から開く小さなメニュー */
  popBg: "#ffffff",
  popBorder: "#e4e4e7",
  popPress: "#f4f4f5",
  popDanger: "#dc2626",
  popDangerPress: "#fef2f2",
  /** 名前の変更の入力欄 */
  editBg: "#ffffff",
  editRing: "#d4d4d8",
  moreHover: "#d4d4d899",
  /** NSFW のチャットを表示しているときの切り替え。bg-amber-200 text-amber-900 */
  nsfwOnBg: "#fde68a",
  nsfwOnText: "#78350f",
};

export type MenuColors = typeof light;

const dark: MenuColors = {
  bg: "#000000",
  active: "#262626",
  press: "#27272a99",
  pressButton: "#27272a",
  item: "#d4d4d8",
  back: "#a1a1aa",
  muted: "#71717a",
  faint: "#a1a1aa",
  line: "#27272a",
  round: "#3a3a3a",
  roundPress: "#4a4a4a",
  stop: "#f87171",
  scrim: "#00000066",
  popBg: "#18181b",
  popBorder: "#3f3f46",
  popPress: "#27272a",
  popDanger: "#f87171",
  popDangerPress: "#450a0a80",
  editBg: "#27272a",
  editRing: "#52525b",
  moreHover: "#3f3f46",
  /** bg-amber-900/60 text-amber-200 */
  nsfwOnBg: "#78350f99",
  nsfwOnText: "#fde68a",
};

export const useMenuColors = (): MenuColors => (useColorScheme() === "dark" ? dark : light);

/** 状態の印の色（Web と同じく、ライトとダークで変えない） */
export const MARK = { asking: "#f59e0b", failed: "#ef4444", unread: "#3b82f6", star: "#fbbf24" };
