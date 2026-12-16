// 画面とも共有する一覧。画面から読むので、何も import しない

export const DANGER_LABELS = {
  delete: "まとめて消すコマンド",
  discard: "変更を捨てる、または履歴を書き換えるコマンド",
  push: "外に送るコマンド",
  publish: "外に公開するコマンド",
  "remote-script": "取ってきたものをそのまま実行するコマンド",
} as const;
export type DangerKind = keyof typeof DANGER_LABELS;
export const DANGER_KINDS = Object.keys(DANGER_LABELS) as [DangerKind, ...DangerKind[]];
export const DANGER_EXAMPLES: Record<DangerKind, string> = {
  delete: "rm -r、find -delete、git clean -f",
  discard: "git reset --hard、git push --force",
  push: "git push",
  publish: "npm publish、gh pr create",
  "remote-script": "curl … | sh",
};

/** 読むだけの定番。最初から許可する（Bot ごとに 1 つずつ外せる） */
export const SAFE_COMMANDS = ["ls", "pwd", "cd", "echo", "true", "cat", "head", "tail", "wc", "grep", "rg", "git status", "git log", "git diff", "git show"] as const;

/** 渡した文章をプログラムとして動かすもの。丸ごと許可すると、何でもできる */
export const SHELLS: readonly string[] = ["sh", "bash", "zsh", "dash", "ksh"];
export const INTERPRETERS: readonly string[] = ["python", "python3", "node", "perl", "ruby", "php"];
/** これより短い秘密の値は、無関係な文字まで消えるので、出力から消さない */
export const MIN_SECRET_CHARS = 8;
