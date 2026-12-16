// 失敗を、モデルとユーザーに伝える文にする
import { InsufficientScopeError, ProtocolError, SdkError, SdkErrorCode, SdkHttpError, UnauthorizedError } from "@modelcontextprotocol/client";
import { externalText, type ToolResult } from "@karakuri/core";

/** つながる前に失敗したもの。相手には何も届いていない */
const NOT_SENT = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT"]);

function* causes(e: unknown): Generator<Record<string, unknown>> {
  for (let x = e, n = 0; x && typeof x === "object" && n < 8; x = (x as { cause?: unknown }).cause, n++) {
    yield x as Record<string, unknown>;
    if (Array.isArray((x as { errors?: unknown }).errors)) for (const y of (x as { errors: unknown[] }).errors) if (y && typeof y === "object") yield y as Record<string, unknown>;
  }
}

export const httpStatus = (e: unknown): number | undefined => {
  for (const x of causes(e)) {
    if (x instanceof UnauthorizedError) return 401;
    if (x instanceof InsufficientScopeError) return 403;
    if (x instanceof SdkHttpError) return x.status;
  }
  return undefined;
};

const notSent = (e: unknown) => [...causes(e)].some((x) => typeof x.code === "string" && NOT_SENT.has(x.code));

/** サーバーが理由を付けて断ったもの。接続は生きている */
export const isRefusal = (e: unknown): e is ProtocolError => e instanceof ProtocolError;

/** ユーザーがログインするまで使えない */
export class LoginRequired extends Error {}
/** 更新の通信に失敗した。次の呼び出しで、また試す */
export class RefreshFailed extends Error {}

const has = (e: unknown, type: new () => Error) => [...causes(e)].some((x) => x instanceof type);
/** ログインのところで止まったときの文。相手に操作は届いていない */
const loginFailure = (name: string, e: unknown): string | undefined =>
  has(e, LoginRequired)
    ? `「${name}」へのログインが必要です。操作は実行されていません。設定の「道具」でログインするよう、ユーザーに伝えてください`
    : has(e, RefreshFailed)
      ? `「${name}」のログインを確かめられませんでした。操作は実行されていません。時間をおいて試してください`
      : undefined;

/** まだ答えられない種類の頼みごとをされた */
export class NeedsInput extends Error {}
/** 見張れない。文はそのまま画面に出す */
export class Unwatchable extends Error {}
/** モデルの利用を断った */
export class Declined extends Error {}

const fail = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });

const AUTH = (name: string) => `「${name}」が認証を受け付けませんでした。操作は実行されていません。設定の「道具」で認証を確かめるよう、ユーザーに伝えてください`;
const SCOPE = "このログインでは、この操作の権限がありません。操作は実行されていません";

/** つなぐところで失敗した。まだ何も頼んでいない */
export function connectFailure(name: string, e: unknown): string {
  const login = loginFailure(name, e);
  if (login) return login;
  const status = httpStatus(e);
  if (status === 401) return AUTH(name);
  if (status === 403) return SCOPE;
  return `「${name}」につながりませんでした。操作は実行されていません`;
}

/** 設定の画面に出す理由。相手が返した文章は出さない */
export function checkFailure(e: unknown): string {
  if (has(e, LoginRequired)) return "ログインが必要です";
  if (has(e, RefreshFailed)) return "認可サーバーからトークンを受け取れませんでした";
  const status = httpStatus(e);
  if (status === 401) return "認証を受け付けませんでした（401）";
  if (status === 403) return "権限がありません（403）";
  if (status) return `サーバーがエラーを返しました（${status}）。MCP の URL か確かめてください`;
  const code = [...causes(e)].map((x) => x.code).find((c) => typeof c === "string" && /^(E[A-Z]+|UND_ERR_\w+|CERT_\w+|DEPTH_\w+|ERR_TLS\w*)$/.test(c));
  if (code) return `つながりませんでした（${String(code)}）`;
  if (e instanceof SdkError && e.code === SdkErrorCode.RequestTimeout) return "応答がありませんでした";
  return "MCP のサーバーとして応答しませんでした。URL を確かめてください";
}

/** 定型文など、人の操作による問い合わせの失敗。画面に出す */
export function askFailure(name: string, e: unknown): string {
  if (e instanceof Unwatchable) return e.message;
  if (e instanceof NeedsInput) return `「${name}」が追加の入力を求めました。会話の外では答えられないので、使えません`;
  if (isRefusal(e)) return `「${name}」に断られました（${e.code}）`;
  return `「${name}」：${checkFailure(e)}`;
}

/** 呼び出しを送るところか、その後で失敗した */
export function callFailure(name: string, e: unknown): ToolResult {
  if (isRefusal(e)) return fail(`「${name}」がエラーを返しました（${e.code}）。${externalText(e.message)}`);
  const login = loginFailure(name, e);
  if (login) return fail(login);
  if (e instanceof NeedsInput) return fail(`「${name}」が途中で求めた入力に、答えられませんでした。操作は完了していません`);
  if (e instanceof Declined) return fail(`「${name}」が AI のモデルを使おうとしましたが、許可されませんでした。操作は完了していません`);
  const status = httpStatus(e);
  if (status === 401) return fail(AUTH(name));
  if (status === 403) return fail(SCOPE);
  if ((status && status >= 400 && status < 500) || notSent(e)) return fail(`「${name}」に送れませんでした${status ? `（${status}）` : ""}。操作は実行されていません`);
  return fail(`「${name}」との接続が途中で切れました。操作は実行された可能性があります。結果を確かめずに、やり直さないでください`);
}
