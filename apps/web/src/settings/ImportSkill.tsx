import { useEffect, useState } from "react";
import { api, type RemoteSkillView, type SkillPreview } from "../lib/api";
import { fileSize, validSkillName } from "@karakuri/client";
import { useApp } from "../lib/store";
import { Button, Checkbox, Field, Input, Modal } from "../components/ui";

/** サーバーが配るスキルの中身を見せてから、手元に取り込む */
export function ImportSkill({ providerId, from, skill, onClose, onDone }: { providerId: string; from: string; skill: RemoteSkillView; onClose(): void; onDone(): void }) {
  const { skills, reloadConfig, toast, report } = useApp();
  const [view, setView] = useState<SkillPreview>();
  const [name, setName] = useState(skill.local ?? skill.name);
  const [file, setFile] = useState("SKILL.md");
  const [read, setRead] = useState(false);
  const [busy, setBusy] = useState(false);
  const replace = !!skill.local;

  useEffect(() => {
    api.previewSkill(providerId, skill.uri).then(setView, (e) => (report(e), onClose()));
  }, [providerId, skill.uri]);

  const taken = !replace && skills.some((s) => s.name === name);
  const shown = view?.files.find((f) => f.path === file);

  const submit = async () => {
    setBusy(true);
    try {
      const r = await api.importSkill(providerId, { uri: skill.uri, name, digest: view!.digest, ...(replace ? { replace } : {}) });
      await reloadConfig();
      toast(r.skipped.length ? `取り込みました。使えないファイル ${r.skipped.length} 個は除きました` : replace ? "新しいものに入れ替えました" : "取り込みました。使わせる Bot の編集画面で選んでください", "success");
      onDone();
    } catch (e) {
      report(e);
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={replace ? `「${skill.local}」を新しくする` : "スキルを取り込む"}
      footer={
        <Button variant="primary" loading={busy} disabled={!view || !read || taken || !validSkillName(name)} onClick={() => void submit()}>
          {replace ? "入れ替える" : "取り込む"}
        </Button>
      }
    >
      <p className="text-sm text-zinc-500">
        「{from}」が配っている手順書です。選んだ Bot は、この手順に従って動きます。取り込んだ後にサーバー側で変わっても、ここで入れ替えるまで手元のものは変わりません。
      </p>
      {!view ? (
        <p className="text-sm text-zinc-500">中身を読み込んでいます…</p>
      ) : (
        <>
          {!replace && (
            <Field label="名前" hint={taken ? "この名前はもう使われています" : "英小文字・数字・- の 64 文字まで"}>
              <Input value={name} onChange={(e) => setName(e.target.value)} className="font-mono" />
            </Field>
          )}
          <p className="text-sm [overflow-wrap:anywhere]">{view.description}</p>
          <div className="flex flex-wrap gap-1.5">
            {view.files.map((f) => (
              <button
                key={f.path}
                type="button"
                aria-pressed={f.path === file}
                onClick={() => setFile(f.path)}
                className={`rounded-lg px-2 py-1 font-mono text-xs [overflow-wrap:anywhere] ${f.path === file ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900" : "bg-zinc-100 dark:bg-zinc-800"}`}
              >
                {f.path}（{fileSize(f.size)}）
              </button>
            ))}
          </div>
          <pre className="max-h-80 overflow-auto rounded-lg bg-zinc-50 p-3 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere] dark:bg-zinc-950">{shown?.text ?? "文字のファイルではないので、表示できません"}</pre>
          {view.scripts && <p className="text-sm text-amber-700 dark:text-amber-400">スクリプトが付いています。コマンドを実行できる Bot に選ぶと、囲いの中で動かせます。</p>}
          {!!view.edited?.length && <p className="text-sm text-amber-700 dark:text-amber-400">手元で変えたところは消えます：{view.edited.join("、")}</p>}
          <Checkbox label="中身を確かめました" checked={read} onChange={setRead} />
        </>
      )}
    </Modal>
  );
}
