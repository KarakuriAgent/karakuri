// コマンド実行の、Bot ごとの設定（純粋関数のみ）
import type { DangerKind } from "@karakuri/tools-command/catalog";
import { INTERPRETERS, SHELLS } from "@karakuri/tools-command/catalog";
import type { ToolAction } from "./api";

export type CommandRule = { prefix: string[]; action: ToolAction } | { exact: string; cwd: string; action: ToolAction };
/** サーバーが既定を埋めるので、どれもないことがある */
export interface CommandSettings {
  workDir?: string;
  readPaths?: string[];
  writePaths?: string[];
  network?: boolean;
  env?: { name: string; secret: boolean; value?: string }[];
  danger?: Partial<Record<DangerKind, ToolAction>>;
  commands?: CommandRule[];
  disabledSafe?: string[];
}

const lines = (xs: string[] | undefined) => [...new Set((xs ?? []).map((x) => x.trim()).filter(Boolean))];

/** 空の行を除く。書きかけを黙って捨てると、思ったのと違う設定になるので例外にする */
export function cleanCommandSettings(raw: Record<string, unknown>): Record<string, unknown> {
  const s = raw as CommandSettings;
  const env = (s.env ?? []).flatMap((e) => {
    const name = e.name.trim();
    if (!name && e.value) throw new Error("名前のない環境変数があります");
    return name ? [{ name, secret: e.secret, ...(e.secret ? {} : { value: e.value ?? "" }) }] : [];
  });
  const commands = (s.commands ?? []).flatMap((r): CommandRule[] => {
    if (!("prefix" in r)) return [r];
    const prefix = r.prefix.map((w) => w.trim()).filter(Boolean);
    return prefix.length ? [{ ...r, prefix }] : [];
  });
  const { workDir, ...rest } = s;
  return { ...rest, ...(workDir?.trim() ? { workDir: workDir.trim() } : {}), readPaths: lines(s.readPaths), writePaths: lines(s.writePaths), env, commands };
}

/** 丸ごと許可すると何でもできるもの */
export const isOpenEnded = (r: CommandRule) => r.action === "allow" && "prefix" in r && [...SHELLS, ...INTERPRETERS, "env", "xargs", "sudo", "eval"].includes(r.prefix[0]?.trim().toLowerCase() ?? "");
