// アプリ（WebView）でプラグインの画面を開くための入場券（docs/mobile-app.md 5 章「HTML の画面と MCP Apps」）。
// WebView の中の読み込みにはヘッダーを付けられないので、Bearer で券をもらい、券と引き換えに
// そのプラグインの画面（/plugin-ui/<id>/）だけに効く Cookie を渡す
import { randomBytes } from "node:crypto";
import type { AuthUser } from "./sessions.js";

export const PLUGIN_UI_COOKIE = "krk_pui";
const TICKET_TTL_MS = 60_000;
const SESSION_TTL_MS = 12 * 3600_000;
const MAX_ENTRIES = 256;

interface Ticket {
  user: AuthUser;
  pluginId: string;
  path: string;
  until: number;
}

interface Access {
  user: AuthUser;
  pluginId: string;
  until: number;
}

export class PluginUiAccess {
  private tickets = new Map<string, Ticket>();
  private sessions = new Map<string, Access>();

  constructor(private now: () => number = Date.now) {}

  /** 1 回だけ、1 分だけ使える券 */
  issue(user: AuthUser, pluginId: string, path: string): string {
    this.purge();
    const ticket = randomBytes(24).toString("base64url");
    this.tickets.set(ticket, { user, pluginId, path, until: this.now() + TICKET_TTL_MS });
    return ticket;
  }

  /** 券を、画面を読むための Cookie の値に替える */
  redeem(ticket: string | undefined): { token: string; pluginId: string; path: string; maxAgeSec: number } | undefined {
    if (!ticket) return undefined;
    const t = this.tickets.get(ticket);
    this.tickets.delete(ticket);
    if (!t || t.until <= this.now()) return undefined;
    this.purge();
    const token = randomBytes(24).toString("base64url");
    this.sessions.set(token, { user: t.user, pluginId: t.pluginId, until: this.now() + SESSION_TTL_MS });
    return { token, pluginId: t.pluginId, path: t.path, maxAgeSec: SESSION_TTL_MS / 1000 };
  }

  /** このプラグインの画面を読んでよい人 */
  user(token: string | undefined, pluginId: string): AuthUser | undefined {
    const a = token ? this.sessions.get(token) : undefined;
    if (!a || a.pluginId !== pluginId || a.until <= this.now()) return undefined;
    return a.user;
  }

  private purge() {
    const now = this.now();
    for (const [k, v] of this.tickets) if (v.until <= now) this.tickets.delete(k);
    for (const [k, v] of this.sessions) if (v.until <= now) this.sessions.delete(k);
    // 多すぎるときは古いものから捨てる
    while (this.tickets.size > MAX_ENTRIES) this.tickets.delete(this.tickets.keys().next().value!);
    while (this.sessions.size > MAX_ENTRIES) this.sessions.delete(this.sessions.keys().next().value!);
  }
}

/**
 * WebView に出す入れ物の画面。中に、Web と同じ sandbox の iframe でプラグインの画面を開き、
 * iframe とアプリ（React Native）の間で postMessage を中継する。ArrayBuffer は base64 にして渡す
 */
export function hostPage(src: string, title: string, nonce: string): string {
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<style>html,body{margin:0;height:100%;background:transparent}iframe{border:0;width:100%;height:100%;display:block}</style>
</head><body>
<iframe id="f" src="${esc(src)}" sandbox="allow-scripts allow-forms" title="${esc(title)}"></iframe>
<script nonce="${nonce}">
(function () {
  var f = document.getElementById("f");
  var rn = window.ReactNativeWebView;
  function enc(buf) { var b = new Uint8Array(buf), s = ""; for (var i = 0; i < b.length; i++) s += String.fromCharCode(b[i]); return { __b64: btoa(s) }; }
  function dec(v) { var s = atob(v.__b64), b = new Uint8Array(s.length); for (var i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return b.buffer; }
  function out(m) {
    if (!m || typeof m !== "object") return m;
    var c = Object.assign({}, m);
    if (c.params && typeof c.params === "object") {
      c.params = Object.assign({}, c.params);
      var d = c.params.data;
      if (d instanceof ArrayBuffer) c.params.data = enc(d);
      else if (ArrayBuffer.isView(d)) c.params.data = enc(d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength));
    }
    return c;
  }
  window.addEventListener("message", function (e) {
    if (e.source !== f.contentWindow || !rn) return;
    rn.postMessage(JSON.stringify(out(e.data)));
  });
  f.addEventListener("load", function () { if (rn) rn.postMessage(JSON.stringify({ __host: "load" })); });
  window.__karakuriDeliver = function (m) {
    if (m && m.data && typeof m.data === "object" && typeof m.data.__b64 === "string") {
      var buf = dec(m.data);
      m.data = buf;
      f.contentWindow.postMessage(m, "*", [buf]);
    } else f.contentWindow.postMessage(m, "*");
  };
})();
</script>
</body></html>`;
}
