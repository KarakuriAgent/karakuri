import { describe, expect, it } from "vitest";
import { createScrollFollow, handleScroll, jumpToBottom, onUserScrollIntent, syncLayout, syncResize, type ScrollMetrics } from "../src/chat/scrollFollow";

const box = (scrollTop: number, scrollHeight: number, clientHeight = 600): ScrollMetrics => ({
  scrollTop,
  scrollHeight,
  clientHeight,
});

describe("scrollFollow", () => {
  it("follows streaming text when pinned to the bottom", () => {
    const s = createScrollFollow();
    const r1 = syncLayout(s, box(0, 1200), "m1");
    expect(r1).toEqual({ nextScrollTop: 1200, following: true });

    // ブラウザが scrollTop を最大値 (600) に丸め、次のチャンクで高さが伸びる
    const r2 = syncLayout(s, box(600, 1240), "m1");
    expect(r2).toEqual({ nextScrollTop: 1240, following: true });
    expect(handleScroll(s, box(640, 1240))).toBe(true);
  });

  it("stops following immediately on even a small upward scroll during streaming", () => {
    const s = createScrollFollow();
    syncLayout(s, box(0, 1200), "m1");

    // 従来の 80px 未満（10px だけ上へ）でも即座に追従解除される
    expect(handleScroll(s, box(590, 1200))).toBe(false);
    // 次のストリーミング更新で下へ引き戻されない
    expect(syncLayout(s, box(590, 1260), "m1")).toEqual({ nextScrollTop: undefined, following: false });
  });

  it("detaches on upward wheel/touch intent even before onScroll fires and ignores stale programmatic scroll", () => {
    const s = createScrollFollow();
    syncLayout(s, box(0, 1200), "m1"); // lastScrollTop = 600

    expect(onUserScrollIntent(s, box(600, 1200), "up")).toBe(false);
    // 直前のプログラムスクロールの scroll イベントが遅れて届いても再追従しない
    expect(handleScroll(s, box(600, 1200))).toBe(false);
    // ストリーミングが来ても下に戻らない
    expect(syncLayout(s, box(600, 1250), "m1")).toEqual({ nextScrollTop: undefined, following: false });
  });

  it("detects upward scroll inside syncLayout even if a render runs before onScroll", () => {
    const s = createScrollFollow();
    syncLayout(s, box(0, 1200), "m1"); // lastScrollTop = 600

    // onScroll より先にストリーミング描画が走った時点で、既に 12px 上に動いていた
    const res = syncLayout(s, box(588, 1230), "m1");
    expect(res).toEqual({ nextScrollTop: undefined, following: false });
  });

  it("does not detach on macOS rubber-band bounce-back or content shrink at the bottom", () => {
    const s = createScrollFollow();
    syncLayout(s, box(0, 1200), "m1");

    // 末尾より下へオーバースクロールしてから跳ね返る
    expect(handleScroll(s, box(620, 1200))).toBe(true);
    expect(handleScroll(s, box(608, 1200))).toBe(true);
    expect(handleScroll(s, box(600, 1200))).toBe(true);

    // 内容が縮んで scrollTop がクランプされた場合も末尾のまま追従を保つ
    expect(handleScroll(s, box(540, 1140))).toBe(true);
  });

  it("allows free scrolling while detached and resumes following only when scrolled back to the bottom", () => {
    const s = createScrollFollow();
    syncLayout(s, box(0, 1600), "m1"); // max = 1000
    handleScroll(s, box(980, 1600)); // 上へスクロール -> 解除
    expect(s.following).toBe(false);

    // 途中まで下へスクロールしてもまだ自由（追従再開しない）
    expect(handleScroll(s, box(500, 1600))).toBe(false);
    expect(handleScroll(s, box(960, 1600))).toBe(false);
    expect(syncLayout(s, box(960, 1660), "m1")).toEqual({ nextScrollTop: undefined, following: false });

    // 一番下付近までスクロールしたら追従を再開する
    expect(handleScroll(s, box(1050, 1660))).toBe(true);
    expect(syncLayout(s, box(1050, 1700), "m1")).toEqual({ nextScrollTop: 1700, following: true });
  });

  it("re-attaches via downward wheel/touch intent when already resting at the bottom", () => {
    const s = createScrollFollow();
    syncLayout(s, box(0, 1200), "m1");
    onUserScrollIntent(s, box(600, 1200), "up");
    expect(s.following).toBe(false);

    expect(onUserScrollIntent(s, box(600, 1200), "down")).toBe(true);
  });

  it("does not detach on upward wheel intent when the conversation fits without scrolling", () => {
    const s = createScrollFollow();
    syncLayout(s, box(0, 400, 600), "m1");
    expect(onUserScrollIntent(s, box(0, 400, 600), "up")).toBe(true);
  });

  it("preserves reading position when older messages are prepended", () => {
    const s = createScrollFollow();
    syncLayout(s, box(0, 1200), "m2");
    handleScroll(s, box(100, 1200)); // fromBottom = 1100
    expect(s.following).toBe(false);

    const res = syncLayout(s, box(100, 2000), "m1");
    expect(res).toEqual({ nextScrollTop: 900, following: false });
  });

  it("re-attaches explicitly via jumpToBottom and follows resize only while attached", () => {
    const s = createScrollFollow();
    syncLayout(s, box(0, 1200), "m1");
    handleScroll(s, box(300, 1200));
    expect(syncResize(s, box(300, 1200, 500))).toEqual({ following: false });

    expect(jumpToBottom(s, box(300, 1200, 500))).toBe(1200);
    expect(s.following).toBe(true);
    expect(syncResize(s, box(700, 1200, 450))).toEqual({ nextScrollTop: 1200, following: true });
  });
});
