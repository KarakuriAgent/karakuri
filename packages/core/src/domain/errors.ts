export type KarakuriErrorCode = "not_found" | "conflict" | "invalid" | "busy" | "upstream" | "unauthorized";

export class KarakuriError extends Error {
  constructor(
    readonly code: KarakuriErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "KarakuriError";
  }
}

export const notFound = (what: string, id: string) => new KarakuriError("not_found", `${what} '${id}' が見つかりません`);
export const conflict = (msg: string) => new KarakuriError("conflict", msg);
export const invalid = (msg: string, details?: unknown) => new KarakuriError("invalid", msg, details);
export const busy = (msg: string) => new KarakuriError("busy", msg);
export const upstream = (msg: string, details?: unknown) => new KarakuriError("upstream", msg, details);
