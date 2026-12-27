import { createContext, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ChevronRight, Download, File as FileIcon, FilePlus, Folder, FolderPlus, Link2, Pencil, RefreshCw, Save, Trash2, Upload, Users } from "lucide-react";
import { badFileName, baseName, fileSize, isImageName, joinPath, MAX_TEXT_VIEW_BYTES, parentPath, pathCrumbs, shareSummary, workspaceFileUrl, type BotGroup, type FileArea, type ShareView, type WorkspaceEntry, type WorkspaceListing } from "@karakuri/client";
import { api, ApiError, type AgentProfile } from "../lib/api";
import { useApp } from "../lib/store";
import { Button, cx, Modal, Textarea } from "../components/ui";
import { SharePanel } from "./SharePanel";

type Opened = { path: string; size: number; kind: "image" | "text" | "binary" | "large"; text?: string; draft?: string; etag?: string };

const when = (iso: string) => new Date(iso).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** 会話の画面が渡す。道具のカードから、そのファイルを作業フォルダで開く */
export const WorkspaceContext = createContext<{ workDir: string; open(path: string): void } | undefined>(undefined);

/**
 * Bot やチャット用エージェントの作業フォルダか、shared のグループの共有フォルダを見て、読み書きする。PC では一覧と中身を並べ、狭い画面では切り替える。
 * file を渡すと、そのファイルを開いた状態で始める
 */
export function FilesPanel({ agent: bot, shared, file, onClose }: { agent: AgentProfile; shared?: BotGroup; file?: string; onClose(): void }) {
  const { bots, report, toast } = useApp();
  const groupId = shared?.id;
  const area = useMemo<FileArea>(() => (groupId ? { groupId } : bot.id), [groupId, bot.id]);
  const label = shared ? "共有フォルダ" : "作業フォルダ";
  const [shares, setShares] = useState<ShareView[]>([]);
  const [editing, setEditing] = useState<ShareView>();
  const [dir, setDir] = useState(() => (file ? parentPath(file) : ""));
  /** 最初に開くファイル。一覧を読んだ後に開く */
  const [pending, setPending] = useState(file);
  const [listing, setListing] = useState<WorkspaceListing>();
  const [error, setError] = useState<string>();
  const [opened, setOpened] = useState<Opened>();
  const [busy, setBusy] = useState(false);
  const upload = useRef<HTMLInputElement>(null);

  const dirty = opened?.draft !== undefined && opened.draft !== opened.text;
  const leave = () => !dirty || confirm(`${baseName(opened!.path)} の変更を保存していません。捨てますか？`);

  const load = useCallback(
    async (path: string) => {
      try {
        const [files, list] = await Promise.all([api.files(area, path), groupId ? api.shares(groupId) : []]);
        setListing(files);
        setShares(list);
        setError(undefined);
      } catch (e) {
        if (e instanceof ApiError && e.status !== 401) setError(e.message);
        else report(e);
      }
    },
    [area, groupId, report],
  );
  useEffect(() => void load(dir), [dir, load]);

  useEffect(() => {
    if (!pending || !listing || listing.path !== parentPath(pending)) return;
    setPending(undefined);
    const e = listing.entries.find((x) => x.name === baseName(pending));
    if (e) void open(e);
    else toast(`見つかりません: ${pending}`, "error");
    // open は毎回作り直すので、一覧を読んだときだけ動かす
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listing, pending]);

  const go = (path: string) => {
    if (!leave()) return;
    setOpened(undefined);
    setDir(path);
  };

  const open = async (e: WorkspaceEntry) => {
    const path = joinPath(dir, e.name);
    if (e.kind === "dir") return go(path);
    if (!leave()) return;
    if (isImageName(e.name)) return setOpened({ path, size: e.size, kind: "image" });
    if (e.size > MAX_TEXT_VIEW_BYTES) return setOpened({ path, size: e.size, kind: "large" });
    try {
      const f = await api.fileContent(area, path);
      setOpened(f.text === undefined ? { path, size: e.size, kind: "binary" } : { path, size: e.size, kind: "text", text: f.text, draft: f.text, ...(f.etag ? { etag: f.etag } : {}) });
    } catch (err) {
      report(err);
    }
  };

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      report(e);
    } finally {
      setBusy(false);
      await load(dir);
    }
  };

  const ask = (label: string, initial = "") => {
    const name = prompt(label, initial);
    if (name === null) return undefined;
    const bad = badFileName(name);
    if (bad) return void toast(bad, "error");
    return name.trim();
  };

  const newFile = () => {
    const name = ask("新しいファイルの名前");
    if (!name || !leave()) return;
    const path = joinPath(dir, name);
    void act(async () => {
      const r = await api.putFile(area, path, "", { create: true });
      setOpened({ path: r.path, size: 0, kind: "text", text: "", draft: "", ...(r.etag ? { etag: r.etag } : {}) });
    });
  };

  const newFolder = () => {
    const name = ask("新しいフォルダの名前");
    if (name) void act(() => api.makeFolder(area, joinPath(dir, name)));
  };

  const rename = (e: WorkspaceEntry) => {
    const name = ask(`「${e.name}」の新しい名前（/ で区切ると、${label}の中の別の場所に動かせます）`, e.name);
    if (!name || name === e.name) return;
    const from = joinPath(dir, e.name);
    void act(async () => {
      const r = await api.moveFile(area, from, joinPath(dir, name));
      if (opened?.path === from) setOpened({ ...opened, path: r.path });
    });
  };

  const remove = (e: WorkspaceEntry) => {
    if (!confirm(e.kind === "dir" ? `フォルダ「${e.name}」を中身ごと削除しますか？元に戻せません。` : `「${e.name}」を削除しますか？元に戻せません。`)) return;
    const path = joinPath(dir, e.name);
    void act(async () => {
      await api.deleteFile(area, path);
      if (opened && (opened.path === path || opened.path.startsWith(`${path}/`))) setOpened(undefined);
    });
  };

  const send = (files: FileList | null) => {
    if (!files?.length) return;
    void act(async () => {
      for (const f of Array.from(files)) {
        const path = joinPath(dir, f.name);
        try {
          await api.putFile(area, path, f, { create: true });
        } catch (e) {
          if (!(e instanceof ApiError && e.status === 409)) throw e;
          if (confirm(`「${f.name}」はすでにあります。置き換えますか？`)) await api.putFile(area, path, f);
        }
      }
    });
  };

  const save = () => {
    if (!opened || opened.draft === undefined) return;
    const { path, draft, etag } = opened;
    void act(async () => {
      const r = await api.putFile(area, path, draft, etag ? { etag } : {});
      setOpened((cur) => (cur?.path === path ? { ...cur, text: draft, size: new TextEncoder().encode(draft).byteLength, ...(r.etag ? { etag: r.etag } : {}) } : cur));
      toast("保存しました");
    });
  };

  const close = () => leave() && onClose();

  if (editing) {
    const done = (ended: boolean) => {
      setEditing(undefined);
      // 終えた共有のファイルを開いていたら閉じる
      if (ended && opened?.path.startsWith(`${editing.folder}/`)) setOpened(undefined);
      void load(dir);
    };
    return <SharePanel share={editing} onDone={done} onClose={() => setEditing(undefined)} />;
  }

  return (
    <Modal open full onClose={close} title={shared ? `${shared.name} の共有フォルダ` : `${bot.name} の作業フォルダ`}>
      <div className="flex h-full min-h-0 flex-col gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <nav className="flex min-w-0 basis-full flex-wrap items-center gap-0.5 text-sm sm:basis-0 sm:flex-1" aria-label="場所">
            <button type="button" className={cx("rounded px-1.5 py-0.5 whitespace-nowrap hover:bg-zinc-100 dark:hover:bg-zinc-800", !dir && "font-medium")} onClick={() => go("")} title={listing?.root}>
              {label}
            </button>
            {pathCrumbs(dir).map((c) => (
              <span key={c.path} className="flex items-center gap-0.5">
                <ChevronRight className="size-3.5 text-zinc-400" />
                <button type="button" className={cx("rounded px-1.5 py-0.5 hover:bg-zinc-100 dark:hover:bg-zinc-800", c.path === dir && "font-medium")} onClick={() => go(c.path)}>
                  {c.name}
                </button>
              </span>
            ))}
          </nav>
          <Button size="sm" variant="ghost" icon={<FilePlus className="size-3.5" />} onClick={newFile} disabled={busy || !!error}>
            ファイル
          </Button>
          <Button size="sm" variant="ghost" icon={<FolderPlus className="size-3.5" />} onClick={newFolder} disabled={busy || !!error}>
            フォルダ
          </Button>
          <Button size="sm" variant="ghost" icon={<Upload className="size-3.5" />} onClick={() => upload.current?.click()} disabled={busy || !!error}>
            アップロード
          </Button>
          <Button size="sm" variant="ghost" aria-label="読み込み直す" title="読み込み直す" icon={<RefreshCw className="size-3.5" />} onClick={() => void load(dir)} />
          <input
            ref={upload}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              send(e.target.files);
              e.target.value = "";
            }}
          />
        </div>

        {error ? (
          <p className="text-sm text-zinc-500">{error}</p>
        ) : (
          <div className="grid min-h-0 flex-1 gap-3 lg:grid-cols-[minmax(260px,2fr)_3fr]">
            <ul className={cx("min-h-0 overflow-y-auto rounded-lg border border-zinc-200 dark:border-zinc-800", opened && "max-lg:hidden")}>
              {dir && (
                <li>
                  <button type="button" className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-zinc-500 hover:bg-zinc-50 dark:hover:bg-zinc-800/50" onClick={() => go(parentPath(dir))}>
                    <ArrowLeft className="size-4" /> 上のフォルダ
                  </button>
                </li>
              )}
              {listing?.entries.map((e) => {
                const path = joinPath(dir, e.name);
                const share = shares.find((x) => x.folder === path);
                return (
                  <li key={e.name} className={cx("group flex items-center gap-1 pr-1 hover:bg-zinc-50 dark:hover:bg-zinc-800/50", opened?.path === path && "bg-zinc-100 dark:bg-zinc-800")}>
                    <button type="button" className="flex min-w-0 flex-1 items-center gap-2 px-3 py-2 text-left" onClick={() => void open(e)}>
                      {e.kind === "dir" ? <Folder className="size-4 shrink-0 text-sky-600 dark:text-sky-400" /> : e.kind === "link" ? <Link2 className="size-4 shrink-0 text-zinc-400" /> : <FileIcon className="size-4 shrink-0 text-zinc-400" />}
                      <span className="min-w-0">
                        <span className="block truncate text-sm">{e.name}</span>
                        {share && <span className="block truncate text-xs text-zinc-500">{shareSummary(share, bots)}</span>}
                      </span>
                      <span className="ml-auto shrink-0 pl-2 text-xs text-zinc-500 tabular-nums">
                        {e.kind === "file" && `${fileSize(e.size)} · `}
                        {when(e.modifiedAt)}
                      </span>
                    </button>
                    <div className="flex shrink-0 pointer-fine:opacity-0 group-hover:opacity-100 focus-within:opacity-100">
                      {share && (
                        <button type="button" className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-200 dark:hover:bg-zinc-700" aria-label={`${e.name} の共有を変える`} title="共有の相手と権限" onClick={() => setEditing(share)}>
                          <Users className="size-3.5" />
                        </button>
                      )}
                      {e.kind !== "dir" && (
                        <a href={workspaceFileUrl(area, path, true)} download={e.name} className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-200 dark:hover:bg-zinc-700" aria-label={`${e.name} を保存`} title="保存">
                          <Download className="size-3.5" />
                        </a>
                      )}
                      <button type="button" className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-200 dark:hover:bg-zinc-700" aria-label={`${e.name} の名前を変える`} title="名前を変える" onClick={() => rename(e)}>
                        <Pencil className="size-3.5" />
                      </button>
                      <button type="button" className="rounded-md p-1.5 text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/50" aria-label={`${e.name} を削除`} title="削除" onClick={() => remove(e)}>
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                  </li>
                );
              })}
              {listing && listing.entries.length === 0 && <li className="px-3 py-6 text-center text-sm text-zinc-500">空のフォルダです</li>}
              {listing?.truncated && <li className="px-3 py-2 text-xs text-zinc-500">多すぎるため、一部だけを表示しています</li>}
            </ul>

            <section className={cx("flex min-h-0 flex-col rounded-lg border border-zinc-200 dark:border-zinc-800", !opened && "max-lg:hidden")}>
              {opened ? (
                <Viewer area={area} opened={opened} busy={busy} onChange={(draft) => setOpened({ ...opened, draft })} onSave={save} onBack={() => leave() && setOpened(undefined)} />
              ) : (
                <p className="m-auto p-6 text-sm text-zinc-500">ファイルを選ぶと、ここに中身が出ます</p>
              )}
            </section>
          </div>
        )}
      </div>
    </Modal>
  );
}

function Viewer({ area, opened, busy, onChange, onSave, onBack }: { area: FileArea; opened: Opened; busy: boolean; onChange(draft: string): void; onSave(): void; onBack(): void }) {
  const dirty = opened.draft !== undefined && opened.draft !== opened.text;
  return (
    <>
      <div className="flex items-center gap-1.5 border-b border-zinc-200 px-2 py-1.5 dark:border-zinc-800">
        <Button size="sm" variant="ghost" className="lg:hidden" aria-label="一覧に戻る" icon={<ArrowLeft className="size-4" />} onClick={onBack} />
        <span className="min-w-0 flex-1 truncate font-mono text-[13px]" title={opened.path}>
          {opened.path}
          {dirty && <span className="text-amber-600"> ●</span>}
        </span>
        <span className="shrink-0 text-xs text-zinc-500">{fileSize(opened.size)}</span>
        <a href={workspaceFileUrl(area, opened.path, true)} download={baseName(opened.path)} className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800" aria-label="保存（ダウンロード）" title="保存（ダウンロード）">
          <Download className="size-4" />
        </a>
        {opened.kind === "text" && (
          <Button size="sm" variant="primary" icon={<Save className="size-3.5" />} loading={busy} disabled={!dirty} onClick={onSave}>
            保存
          </Button>
        )}
      </div>
      {opened.kind === "text" ? (
        <Textarea
          value={opened.draft ?? ""}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "s") {
              e.preventDefault();
              if (dirty) onSave();
            }
          }}
          spellCheck={false}
          className="min-h-0 flex-1 resize-none rounded-none border-0 py-2 font-mono text-[13px] leading-relaxed focus:ring-0"
          aria-label={`${opened.path} の中身`}
        />
      ) : opened.kind === "image" ? (
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-zinc-50 p-3 dark:bg-zinc-950">
          <img src={workspaceFileUrl(area, opened.path)} alt={opened.path} className="max-h-full max-w-full object-contain" />
        </div>
      ) : (
        <p className="m-auto p-6 text-center text-sm text-zinc-500">
          {opened.kind === "large" ? "大きいので、ここでは開きません。" : "文字のファイルではないので、ここでは開けません。"}
          <br />
          上の保存のボタンから受け取れます。
        </p>
      )}
    </>
  );
}
