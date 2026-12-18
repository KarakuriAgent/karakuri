export interface ScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

export interface ScrollFollowState {
  /** 末尾に追従しているか */
  following: boolean;
  /** 前回確認した scrollTop（最大スクロール位置でクランプ済み） */
  lastScrollTop: number;
  /** 先頭メッセージ ID（古い履歴を上に足したときのアンカー用） */
  first?: string;
  /** 末尾からの距離（scrollHeight - scrollTop） */
  fromBottom: number;
}

/** サブピクセル誤差や拡大率の丸めを吸収する許容値 */
const BOTTOM_EPSILON = 2;
/** 下方向にスクロールして末尾付近に戻ったとき、再び追従し始める距離 */
const REATTACH_THRESHOLD = 16;

const maxScroll = (m: ScrollMetrics) => Math.max(0, m.scrollHeight - m.clientHeight);
const clampScrollTop = (m: ScrollMetrics) => Math.min(Math.max(0, m.scrollTop), maxScroll(m));

export function createScrollFollow(): ScrollFollowState {
  return { following: true, lastScrollTop: 0, fromBottom: 0 };
}

/** wheel や touch など、ユーザーのスクロール開始時点で追従を切り替える */
export function onUserScrollIntent(state: ScrollFollowState, m: ScrollMetrics, direction: "up" | "down"): boolean {
  if (direction === "up") {
    if (m.scrollTop > 0) state.following = false;
  } else if (!state.following) {
    if (maxScroll(m) - m.scrollTop <= REATTACH_THRESHOLD) state.following = true;
  }
  return state.following;
}

/** scroll イベントで追従状態を更新する */
export function handleScroll(state: ScrollFollowState, m: ScrollMetrics): boolean {
  const max = maxScroll(m);
  const dist = max - m.scrollTop;
  const prev = state.lastScrollTop;
  const scrolledUp = m.scrollTop < prev - 0.5;
  const scrolledDown = m.scrollTop > prev + 0.5;

  state.fromBottom = m.scrollHeight - m.scrollTop;
  state.lastScrollTop = clampScrollTop(m);

  if (max <= BOTTOM_EPSILON) {
    state.following = true;
  } else if (state.following) {
    // ラバーバンドの跳ね返りや高さ縮小のクランプでは dist <= BOTTOM_EPSILON なので解除しない
    if (scrolledUp && dist > BOTTOM_EPSILON) state.following = false;
  } else if (scrolledDown && dist <= REATTACH_THRESHOLD) {
    state.following = true;
  }
  return state.following;
}

/** 内容の更新後に、追従中なら末尾へ、上に足されたなら読んでいた位置を保つ */
export function syncLayout(state: ScrollFollowState, m: ScrollMetrics, first?: string): { nextScrollTop?: number; following: boolean } {
  const max = maxScroll(m);
  const dist = max - m.scrollTop;

  // onScroll より先に描画が走った場合でも、ユーザーが上に動かしていたら追従を切る
  if (state.following && m.scrollTop < state.lastScrollTop - 0.5 && dist > BOTTOM_EPSILON) {
    state.following = false;
  } else if (max <= BOTTOM_EPSILON) {
    state.following = true;
  }

  let nextScrollTop: number | undefined;
  if (state.following) {
    nextScrollTop = m.scrollHeight;
    state.lastScrollTop = max;
    state.fromBottom = m.scrollHeight - max;
  } else if (state.first !== first) {
    const target = Math.max(0, Math.min(max, m.scrollHeight - state.fromBottom));
    nextScrollTop = target;
    state.lastScrollTop = target;
    state.fromBottom = m.scrollHeight - target;
  } else {
    state.lastScrollTop = clampScrollTop(m);
    state.fromBottom = m.scrollHeight - m.scrollTop;
  }
  state.first = first;
  return { nextScrollTop, following: state.following };
}

/** 要素のサイズ変化（入力欄の伸縮や埋め込み画面のリサイズなど）に合わせる */
export function syncResize(state: ScrollFollowState, m: ScrollMetrics): { nextScrollTop?: number; following: boolean } {
  const max = maxScroll(m);
  const dist = max - m.scrollTop;

  if (state.following && m.scrollTop < state.lastScrollTop - 0.5 && dist > BOTTOM_EPSILON) {
    state.following = false;
  } else if (max <= BOTTOM_EPSILON) {
    state.following = true;
  }

  if (state.following) {
    state.lastScrollTop = max;
    state.fromBottom = m.scrollHeight - max;
    return { nextScrollTop: m.scrollHeight, following: true };
  }
  state.lastScrollTop = clampScrollTop(m);
  state.fromBottom = m.scrollHeight - m.scrollTop;
  return { following: false };
}

/** 明示的に末尾へ移動し、追従を再開する */
export function jumpToBottom(state: ScrollFollowState, m: ScrollMetrics): number {
  const max = maxScroll(m);
  state.following = true;
  state.lastScrollTop = max;
  state.fromBottom = m.scrollHeight - max;
  return m.scrollHeight;
}

/** イベント発生元の内側に、指定方向へまだスクロールできる要素があるか */
export function canInnerScroll(target: EventTarget | null, boundary: HTMLElement, direction: "up" | "down"): boolean {
  let el = target instanceof Element ? target : null;
  while (el && el !== boundary) {
    if (el.scrollHeight > el.clientHeight + 1) {
      const overflowY = getComputedStyle(el).overflowY;
      if (overflowY === "auto" || overflowY === "scroll") {
        if (direction === "up" ? el.scrollTop > 0 : el.scrollTop + el.clientHeight < el.scrollHeight - 1) return true;
      }
    }
    el = el.parentElement;
  }
  return false;
}
