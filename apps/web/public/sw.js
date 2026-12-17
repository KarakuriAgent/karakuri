// 通知だけを扱う。画面や API はキャッシュしない（古い画面が残らないように）

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (e) => {
  let n = {};
  try {
    n = e.data.json().notification ?? {};
  } catch {
    // 読めなくても、必ず何か出す。出さないと、登録を取り消すブラウザがある
  }
  e.waitUntil(
    self.registration.showNotification(n.title || "karakuri", {
      body: n.body || "新着があります",
      lang: "ja",
      icon: "/icon-192.png",
      badge: "/badge.png",
      ...(n.tag ? { tag: n.tag, renotify: true } : {}),
      data: { url: n.navigate },
    }),
  );
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(open(e.notification.data?.url));
});

async function open(to) {
  const url = new URL(to || "/", self.location.origin);
  if (url.origin !== self.location.origin) return;
  const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  // ログインの画面などは、会話を切り替えられない
  const pages = all.filter((c) => !/^\/(auth|oauth|v1)\//.test(new URL(c.url).pathname));
  const page = pages.find((c) => new URL(c.url).pathname === url.pathname) ?? pages.find((c) => c.visibilityState === "visible") ?? pages[0];
  if (!page) return self.clients.openWindow(url.href);
  // 前に出せなくても、会話は切り替える
  page.postMessage({ type: "open", path: url.pathname });
  await page.focus().catch(() => {});
}
