import { useEffect, useRef, useState } from "react";
import { ArrowLeft, FileText, FolderUp, PencilLine, Plus, RefreshCw, Trash2, Upload } from "lucide-react";
import { api, type SkillDetail } from "../lib/api";
import { fileSize, folderFiles, newSkill, skillName, validSkillName } from "@karakuri/client";
import { useApp } from "../lib/store";
import { Badge, Button, Card, EmptyState, Field, Input, Modal, Textarea } from "../components/ui";

const NAME_HINT = "英小文字・数字・- の 64 文字まで。後から変えられません";

export function SkillsTab() {
  const { skills, skillsRoot, reloadConfig, report } = useApp();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = async () => {
    setBusy(true);
    await reloadConfig().catch(report);
    setBusy(false);
  };
  // 画面の外で置いたものも出す
  useEffect(() => void reload(), []);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 text-sm text-zinc-500 [overflow-wrap:anywhere]">
          置き場所：<code className="text-xs">{skillsRoot}</code>
        </p>
        <div className="flex gap-2">
          <Button icon={<RefreshCw className="size-4" />} loading={busy} onClick={() => void reload()}>
            再読み込み
          </Button>
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
            追加
          </Button>
        </div>
      </div>
      {skills.length === 0 && <EmptyState title="スキルがありません">追加すると、Bot の編集画面で選べるようになります。Bot は、当てはまる依頼を受けたときに手順書を読んで従います。</EmptyState>}
      {skills.map((s, i) => (
        <Card key={`${s.name}-${i}`}>
          <button className="block w-full p-4 text-left" onClick={() => setEditing(s.name)}>
            <span className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{s.name}</span>
              {s.error && <Badge tone="amber">使えません</Badge>}
              {s.scripts && <Badge>スクリプト付き</Badge>}
              {s.from && <Badge>{s.from}から</Badge>}
              {s.usedBy.map((n, j) => (
                <Badge key={j} tone="blue">
                  {n}
                </Badge>
              ))}
            </span>
            <span className={`mt-1 line-clamp-2 text-sm [overflow-wrap:anywhere] ${s.error ? "text-amber-700 dark:text-amber-400" : "text-zinc-500"}`}>{s.error ?? s.description}</span>
          </button>
        </Card>
      ))}
      {adding && <AddSkill onClose={() => setAdding(false)} />}
      {editing && <EditSkill name={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

type Picked = ReturnType<typeof folderFiles<File>>;

function AddSkill({ onClose }: { onClose(): void }) {
  const { skills, reloadConfig, toast, report } = useApp();
  const [mode, setMode] = useState<"folder" | "write" | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<Picked>();
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const pick = (list: FileList | null) => {
    if (!list?.length) return;
    const p = folderFiles([...list]);
    if (!p.files.some((f) => f.path === "SKILL.md")) return toast("選んだフォルダのすぐ下に SKILL.md がありません", "error");
    setPicked(p);
    setName(skillName(p.folder));
    setMode("folder");
  };
  const taken = skills.some((s) => s.name === name);
  const ready = validSkillName(name) && !taken && (mode === "folder" ? !!picked : !!description.trim() && !!text.trim());

  const submit = async () => {
    setBusy(true);
    try {
      if (mode === "folder") await api.uploadSkill(name, picked!.files);
      else await api.createSkill(name, newSkill(name, description, text));
      await reloadConfig();
      toast("追加しました。使わせる Bot の編集画面で選んでください", "success");
      onClose();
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
      title="スキルを追加"
      footer={
        mode && (
          <>
            <Button className="mr-auto" icon={<ArrowLeft className="size-4" />} disabled={busy} onClick={() => setMode(null)}>
              戻る
            </Button>
            <Button variant="primary" loading={busy} disabled={!ready} onClick={() => void submit()}>
              追加
            </Button>
          </>
        )
      }
    >
      <input
        ref={(el) => {
          input.current = el;
          el?.setAttribute("webkitdirectory", "");
        }}
        type="file"
        hidden
        onChange={(e) => {
          pick(e.target.files);
          e.target.value = "";
        }}
      />
      {!mode && (
        <div className="grid gap-3 sm:grid-cols-2">
          {(
            [
              [FolderUp, "フォルダを選ぶ", "SKILL.md の入ったフォルダを、付属のファイルごと追加します", () => input.current?.click()],
              [PencilLine, "新しく書く", "名前・説明・手順だけで作ります", () => setMode("write")],
            ] as const
          ).map(([Icon, title, desc, go]) => (
            <button key={title} className="rounded-xl border border-zinc-200 p-4 text-left hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-800/60" onClick={go}>
              <Icon className="size-5 text-zinc-500" />
              <span className="mt-2 block font-medium">{title}</span>
              <span className="mt-1 block text-sm text-zinc-500">{desc}</span>
            </button>
          ))}
        </div>
      )}
      {mode && (
        <Field label="名前" hint={taken ? "この名前はもう使われています" : NAME_HINT}>
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="weekly-report" className="font-mono" />
        </Field>
      )}
      {mode === "folder" && picked && (
        <>
          <p className="text-sm text-zinc-500">
            {picked.files.length} ファイル（{fileSize(picked.files.reduce((n, f) => n + f.file.size, 0))}）
          </p>
          <ul className="max-h-60 overflow-y-auto rounded-lg bg-zinc-50 p-3 font-mono text-xs [overflow-wrap:anywhere] dark:bg-zinc-800/50">
            {picked.files.map((f) => (
              <li key={f.path}>{f.path}</li>
            ))}
          </ul>
          <p className="text-sm text-zinc-500">外から入手したものは、中身を読んでから追加してください。選んだ Bot は、この手順に従って動きます。</p>
        </>
      )}
      {mode === "write" && (
        <>
          <Field label="説明" hint="Bot はこの 1 行を見て、読むかどうかを決めます。「何を・どんなときに」を短く書きます">
            <Input value={description} maxLength={1024} onChange={(e) => setDescription(e.target.value)} placeholder="週報を書く。「今週のまとめ」を頼まれたときに使う" />
          </Field>
          <Field label="手順">
            <Textarea rows={14} value={text} onChange={(e) => setText(e.target.value)} placeholder={"1. 今週の予定と、終わったことを確認する\n2. …"} />
          </Field>
        </>
      )}
    </Modal>
  );
}

/** 開いているファイル。text がなければ文字のファイルではない */
interface OpenFile {
  path: string;
  text?: string;
  etag?: string;
}

function EditSkill({ name, onClose }: { name: string; onClose(): void }) {
  const { reloadConfig, toast, report } = useApp();
  const [skill, setSkill] = useState<SkillDetail>();
  const [content, setContent] = useState("");
  const [file, setFile] = useState<OpenFile>();
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const upload = useRef<HTMLInputElement>(null);
  const target = useRef<string>(undefined);

  const show = (s: SkillDetail) => {
    setSkill(s);
    setContent(s.content);
  };
  useEffect(() => {
    api.skill(name).then(show, (e) => (report(e), onClose()));
  }, [name]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      report(e);
    } finally {
      setBusy(false);
    }
  };
  const mainDirty = !!skill && content !== skill.content;
  const fileDirty = file?.text !== undefined && draft !== file.text;
  const discard = (dirty: boolean, go: () => void) => (!dirty || confirm("保存していない変更があります。破棄しますか？")) && go();
  const close = () => discard(mainDirty || fileDirty, onClose);
  /** 付属のファイルを変えた後。書きかけの SKILL.md は残す */
  const refresh = async () => {
    const s = await api.skill(name);
    setSkill((cur) => (cur ? { ...cur, files: s.files, scripts: s.scripts } : s));
    await reloadConfig();
  };

  const open = (path: string) =>
    run(async () => {
      const f = await api.skillFile(name, path);
      setFile({ path, ...f });
      setDraft(f.text ?? "");
    });
  const save = () =>
    run(async () => {
      if (file) {
        const r = await api.putSkillFile(name, file.path, new Blob([draft]), file.etag);
        setFile({ path: file.path, text: draft, etag: r.headers.get("etag") ?? undefined });
        await refresh();
      } else {
        show(await api.updateSkill(name, content, skill!.revision));
        await reloadConfig();
      }
      toast("保存しました", "success");
    });
  const addFile = () => {
    const path = prompt("追加するファイルの場所（例：references/example.md）")?.trim();
    if (!path) return;
    if (skill!.files.some((f) => f.path === path)) return toast("同じ名前のファイルがあります", "error");
    void run(async () => {
      await api.putSkillFile(name, path, new Blob([""]));
      await refresh();
      const f = await api.skillFile(name, path);
      setFile({ path, ...f });
      setDraft("");
    });
  };
  const choose = (path?: string) => {
    target.current = path;
    upload.current?.click();
  };
  const send = (f: File | undefined) => {
    if (!f) return;
    const path = target.current ?? prompt("置く場所", f.name)?.trim();
    if (!path) return;
    if (!target.current && skill!.files.some((x) => x.path === path) && !confirm(`${path} を置き換えますか？`)) return;
    void run(async () => {
      await api.putSkillFile(name, path, f);
      await refresh();
      if (file) setFile(undefined);
      toast("保存しました", "success");
    });
  };
  const removeFile = () =>
    confirm(`${file!.path} を削除しますか？元に戻せません。`) &&
    void run(async () => {
      await api.deleteSkillFile(name, file!.path);
      setFile(undefined);
      await refresh();
    });
  const remove = () =>
    confirm(`スキル「${name}」を、付属のファイルごと削除しますか？元に戻せません。`) &&
    void run(async () => {
      await api.deleteSkill(name);
      await reloadConfig();
      onClose();
    });

  return (
    <Modal
      open
      wide
      onClose={close}
      title={file ? `${name} / ${file.path}` : name}
      footer={
        <>
          <Button className="mr-auto" variant="danger" icon={<Trash2 className="size-3.5" />} disabled={busy || !skill} onClick={file ? removeFile : remove}>
            削除
          </Button>
          {file ? (
            <Button icon={<ArrowLeft className="size-4" />} onClick={() => discard(fileDirty, () => setFile(undefined))}>
              戻る
            </Button>
          ) : (
            <Button onClick={close}>閉じる</Button>
          )}
          <Button variant="primary" loading={busy} disabled={!(file ? fileDirty : mainDirty)} onClick={() => void save()}>
            保存
          </Button>
        </>
      }
    >
      <input
        ref={upload}
        type="file"
        hidden
        onChange={(e) => {
          send(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      {!skill ? (
        <p className="text-sm text-zinc-500">読み込んでいます…</p>
      ) : file ? (
        file.text === undefined ? (
          <div className="space-y-3 text-sm text-zinc-500">
            <p>文字のファイルではないので、ここでは編集できません。</p>
            <Button icon={<Upload className="size-4" />} disabled={busy} onClick={() => choose(file.path)}>
              別のファイルに置き換える
            </Button>
          </div>
        ) : (
          <Textarea rows={22} value={draft} onChange={(e) => setDraft(e.target.value)} className="font-mono text-xs" spellCheck={false} aria-label={file.path} />
        )
      ) : (
        <>
          {skill.error && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 [overflow-wrap:anywhere] dark:bg-amber-950 dark:text-amber-300">{skill.error}</p>}
          <Field label="SKILL.md" hint="先頭の --- の間に、Bot に見せる説明（description）を書きます。直した内容は、Bot が次に読んだときから使われます">
            <Textarea rows={16} value={content} onChange={(e) => setContent(e.target.value)} className="font-mono text-xs" spellCheck={false} />
          </Field>
          <section className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-[13px] font-medium text-zinc-700 dark:text-zinc-300">付属のファイル（{skill.files.length}）</h3>
              <div className="flex gap-2">
                <Button size="sm" icon={<Plus className="size-3.5" />} disabled={busy} onClick={addFile}>
                  新しく書く
                </Button>
                <Button size="sm" icon={<Upload className="size-3.5" />} disabled={busy} onClick={() => choose()}>
                  ファイルを選ぶ
                </Button>
              </div>
            </div>
            {skill.files.length > 0 && (
              <ul className="max-h-60 overflow-y-auto rounded-lg border border-zinc-200 dark:border-zinc-800">
                {skill.files.map((f) => (
                  <li key={f.path}>
                    <button className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-zinc-50 dark:hover:bg-zinc-800/60" disabled={busy} onClick={() => void open(f.path)}>
                      <FileText className="size-3.5 shrink-0 text-zinc-400" />
                      <span className="min-w-0 flex-1 font-mono text-xs [overflow-wrap:anywhere]">{f.path}</span>
                      <span className="shrink-0 text-xs text-zinc-500">{fileSize(f.size)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </Modal>
  );
}
