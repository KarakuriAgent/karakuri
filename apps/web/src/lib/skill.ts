// スキル（手順書）の追加で使う、純粋な処理

/** 送る前に除くもの。サーバーも同じものを取り込まない */
const ignored = (path: string) => path.split("/").some((p) => p.startsWith(".") || p === "node_modules" || p === "__pycache__");

/** 選んだフォルダの中身を、フォルダからの相対パスにする */
export function folderFiles<F extends { webkitRelativePath: string }>(list: F[]): { folder: string; files: { path: string; file: F }[] } {
  const files = list.map((file) => ({ path: file.webkitRelativePath.split("/").slice(1).join("/"), file })).filter((f) => f.path && !ignored(f.path));
  return { folder: list[0]?.webkitRelativePath.split("/")[0] ?? "", files };
}

export const skillName = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);
export const validSkillName = (s: string) => /^[a-z0-9][a-z0-9-]{0,63}$/.test(s);

/** YAML の文字列は JSON の文字列を含むので、記号や引用符が入っていても壊れない */
export const newSkill = (name: string, description: string, body: string) => `---\nname: ${JSON.stringify(name)}\ndescription: ${JSON.stringify(description.trim())}\n---\n\n${body.trim()}\n`;

export const fileSize = (n: number) => (n < 1_000 ? `${n} B` : n < 1_000_000 ? `${Math.round(n / 1_000)} KB` : `${(n / 1_000_000).toFixed(1)} MB`);
