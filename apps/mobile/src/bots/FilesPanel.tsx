// Web の bots/FilesPanel.tsx を移したもの。Bot の作業フォルダを見て、読み書きする。狭い画面なので、一覧と中身を切り替える
import { createContext, useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Image, Pressable, Text, View } from "react-native";
import * as DocumentPicker from "expo-document-picker";
import { Directory, File as FsFile, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { ArrowLeft, ChevronRight, Download, File as FileIcon, FilePlus, Folder, FolderPlus, Link2, Pencil, RefreshCw, Save, Trash2, Upload, Users } from "lucide-react-native";
import { ApiError, badFileName, baseName, fileSize, isImageName, joinPath, MAX_TEXT_VIEW_BYTES, parentPath, pathCrumbs, shareSummary, workspaceFileUrl, type AgentProfile, type BotGroup, type FileArea, type ShareView, type WorkspaceEntry, type WorkspaceListing } from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { useSession } from "../session";
import { Button, confirmAsk, Hint, Input, Modal, mono, Textarea } from "../ui/kit";
import { useTheme } from "../ui/theme";
import { SharePanel } from "./SharePanel";

type Opened = { path: string; size: number; kind: "image" | "text" | "binary" | "large"; text?: string; draft?: string; etag?: string };
/** 名前を入れている途中のもの。アプリには prompt() がないので、一覧の上に入力欄を出す */
type Naming = { mode: "file" } | { mode: "folder" } | { mode: "rename"; entry: WorkspaceEntry };

const when = (iso: string) => new Date(iso).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

function useFileSource(area: FileArea) {
  const { session } = useSession();
  return {
    url: (path: string, download = false) => `${session?.server ?? ""}${workspaceFileUrl(area, path, download)}`,
    headers: { authorization: `Bearer ${session?.token ?? ""}` },
  };
}

/** 会話の画面が渡す。道具のカードから、そのファイルを作業フォルダで開く */
export const WorkspaceContext = createContext<{ workDir: string; open(path: string): void } | undefined>(undefined);

/** Bot やチャット用エージェントの作業フォルダか、shared のグループの共有フォルダ。file を渡すと、そのファイルを開いた状態で始める */
export function FilesPanel({ agent: bot, shared, file, onClose }: { agent: AgentProfile; shared?: BotGroup; file?: string; onClose(): void }) {
  const { api } = useClient();
  const { bots, report, toast } = useApp();
  const t = useTheme();
  const groupId = shared?.id;
  const area = useMemo<FileArea>(() => (groupId ? { groupId } : bot.id), [groupId, bot.id]);
  const source = useFileSource(area);
  const label = shared ? "共有フォルダ" : "作業フォルダ";
  const [shares, setShares] = useState<ShareView[]>([]);
  const [editing, setEditing] = useState<ShareView>();
  const [dir, setDir] = useState(() => (file ? parentPath(file) : ""));
  /** 最初に開くファイル。一覧を読んだ後に開く */
  const [pending, setPending] = useState(file);
  const [listing, setListing] = useState<WorkspaceListing>();
  const [error, setError] = useState<string>();
  const [opened, setOpened] = useState<Opened>();
  const [naming, setNaming] = useState<Naming>();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [sharing, setSharing] = useState<string>();

  const dirty = opened?.draft !== undefined && opened.draft !== opened.text;
  const leave = async () => !dirty || (await confirmAsk(`${baseName(opened!.path)} の変更を保存していません。捨てますか？`, { ok: "捨てる", destructive: true }));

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
    [api, area, groupId, report],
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

  const go = async (path: string) => {
    if (!(await leave())) return;
    setOpened(undefined);
    setNaming(undefined);
    setDir(path);
  };

  const open = async (e: WorkspaceEntry) => {
    const path = joinPath(dir, e.name);
    if (e.kind === "dir") return go(path);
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
      return true;
    } catch (e) {
      report(e);
      return false;
    } finally {
      setBusy(false);
      await load(dir);
    }
  };

  const startNaming = (n: Naming) => {
    setNaming(n);
    setName(n.mode === "rename" ? n.entry.name : "");
  };

  const submitName = async () => {
    const target = naming;
    if (!target) return;
    const bad = badFileName(name);
    if (bad) return toast(bad, "error");
    const n = name.trim();
    const done = await act(async () => {
      if (target.mode === "folder") await api.makeFolder(area, joinPath(dir, n));
      else if (target.mode === "file") {
        const r = await api.putFile(area, joinPath(dir, n), "", { create: true });
        setOpened({ path: r.path, size: 0, kind: "text", text: "", draft: "", ...(r.etag ? { etag: r.etag } : {}) });
      } else if (n !== target.entry.name) await api.moveFile(area, joinPath(dir, target.entry.name), joinPath(dir, n));
    });
    if (done) setNaming(undefined);
  };

  const remove = async (e: WorkspaceEntry) => {
    const ok = await confirmAsk(e.kind === "dir" ? `フォルダ「${e.name}」を中身ごと削除しますか？元に戻せません。` : `「${e.name}」を削除しますか？元に戻せません。`, { ok: "削除", destructive: true });
    if (ok) await act(() => api.deleteFile(area, joinPath(dir, e.name)));
  };

  const upload = async () => {
    const r = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
    if (!r.assets?.length) return;
    await act(async () => {
      for (const a of r.assets!) {
        const path = joinPath(dir, a.name);
        const data = await new FsFile(a.uri).bytes();
        try {
          await api.putFile(area, path, data, { create: true });
        } catch (e) {
          if (!(e instanceof ApiError && e.status === 409)) throw e;
          if (await confirmAsk(`「${a.name}」はすでにあります。置き換えますか？`, { ok: "置き換える" })) await api.putFile(area, path, data);
        }
      }
    });
  };

  /** 端末に受け取ってから、共有の画面を出す（保存も、別のアプリで開くのもここから） */
  const share = async (path: string) => {
    setSharing(path);
    try {
      const dirOnDevice = new Directory(Paths.cache, "workspace", (groupId ? `group_${groupId}` : bot.id).replace(/[^A-Za-z0-9_-]/g, "_"));
      dirOnDevice.create({ intermediates: true, idempotent: true });
      const file = await FsFile.downloadFileAsync(source.url(path, true), new FsFile(dirOnDevice, baseName(path).replace(/[/\\]/g, "_") || "file"), { headers: source.headers, idempotent: true });
      if (!(await Sharing.isAvailableAsync())) return toast("この端末では共有できません", "error");
      await Sharing.shareAsync(file.uri, { dialogTitle: baseName(path) });
    } catch (e) {
      report(e);
    } finally {
      setSharing(undefined);
    }
  };

  const save = async () => {
    if (!opened || opened.draft === undefined) return;
    const { path, draft, etag } = opened;
    const done = await act(async () => {
      const r = await api.putFile(area, path, draft, etag ? { etag } : {});
      setOpened((cur) => (cur?.path === path ? { ...cur, text: draft, size: new TextEncoder().encode(draft).byteLength, ...(r.etag ? { etag: r.etag } : {}) } : cur));
    });
    if (done) toast("保存しました");
  };

  const close = async () => (await leave()) && onClose();
  const iconButton = { padding: 6, borderRadius: 6 } as const;

  if (editing) {
    const done = () => {
      setEditing(undefined);
      void load(dir);
    };
    return <SharePanel share={editing} onDone={done} onClose={() => setEditing(undefined)} />;
  }

  if (opened) {
    return (
      <Modal open onClose={() => void close()} title={baseName(opened.path)}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Button size="sm" variant="ghost" icon={ArrowLeft} accessibilityLabel="一覧に戻る" onPress={async () => (await leave()) && setOpened(undefined)} />
          <Text numberOfLines={1} style={{ flex: 1, fontFamily: mono, fontSize: 12, color: t.subtle }}>
            {opened.path}
            {dirty ? <Text style={{ color: t.warn }}> ●</Text> : null}
          </Text>
          <Text style={{ fontSize: 12, color: t.subtle }}>{fileSize(opened.size)}</Text>
          <Pressable onPress={() => void share(opened.path)} disabled={!!sharing} hitSlop={6} style={iconButton} accessibilityLabel="保存・共有">
            {sharing === opened.path ? <ActivityIndicator size="small" /> : <Download size={18} color={t.subtle} />}
          </Pressable>
        </View>
        {opened.kind === "text" ? (
          <>
            <Textarea value={opened.draft ?? ""} onChangeText={(draft) => setOpened({ ...opened, draft })} rows={16} autoCapitalize="none" autoCorrect={false} spellCheck={false} style={{ fontFamily: mono, fontSize: 13 }} accessibilityLabel={`${opened.path} の中身`} />
            <Button variant="primary" icon={Save} loading={busy} disabled={!dirty} onPress={() => void save()}>
              保存
            </Button>
          </>
        ) : opened.kind === "image" ? (
          <Image source={{ uri: source.url(opened.path), headers: source.headers }} style={{ width: "100%", aspectRatio: 1, borderRadius: 8, backgroundColor: t.surface }} resizeMode="contain" accessibilityLabel={opened.path} />
        ) : (
          <Hint style={{ textAlign: "center", paddingVertical: 24 }}>{opened.kind === "large" ? "大きいので、ここでは開きません。" : "文字のファイルではないので、ここでは開けません。"}右上のボタンから受け取れます。</Hint>
        )}
      </Modal>
    );
  }

  return (
    <Modal open onClose={() => void close()} title={shared ? `${shared.name} の共有フォルダ` : `${bot.name} の作業フォルダ`}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 2 }}>
        <Pressable onPress={() => void go("")} hitSlop={4} style={{ paddingHorizontal: 4, paddingVertical: 2 }}>
          <Text style={{ fontSize: 14, color: t.text, fontWeight: dir ? "400" : "600" }}>{label}</Text>
        </Pressable>
        {pathCrumbs(dir).map((c) => (
          <View key={c.path} style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
            <ChevronRight size={14} color={t.subtle} />
            <Pressable onPress={() => void go(c.path)} hitSlop={4} style={{ paddingHorizontal: 4, paddingVertical: 2 }}>
              <Text style={{ fontSize: 14, color: t.text, fontWeight: c.path === dir ? "600" : "400" }}>{c.name}</Text>
            </Pressable>
          </View>
        ))}
      </View>
      {listing ? <Hint small>{listing.root}</Hint> : null}

      {error ? (
        <Hint>{error}</Hint>
      ) : (
        <>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
            <Button size="sm" variant="ghost" icon={FilePlus} onPress={() => startNaming({ mode: "file" })} disabled={busy}>
              ファイル
            </Button>
            <Button size="sm" variant="ghost" icon={FolderPlus} onPress={() => startNaming({ mode: "folder" })} disabled={busy}>
              フォルダ
            </Button>
            <Button size="sm" variant="ghost" icon={Upload} onPress={() => void upload()} disabled={busy}>
              アップロード
            </Button>
            <Button size="sm" variant="ghost" icon={RefreshCw} accessibilityLabel="読み込み直す" onPress={() => void load(dir)} />
          </View>

          {naming ? (
            <View style={{ gap: 8 }}>
              <Input
                value={name}
                onChangeText={setName}
                placeholder={naming.mode === "rename" ? "新しい名前（/ で区切ると別の場所に動かせます）" : naming.mode === "file" ? "新しいファイルの名前" : "新しいフォルダの名前"}
                autoCapitalize="none"
                autoCorrect={false}
                autoFocus
                onSubmitEditing={() => void submitName()}
              />
              <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
                <Button size="sm" onPress={() => setNaming(undefined)}>
                  やめる
                </Button>
                <Button size="sm" variant="primary" loading={busy} onPress={() => void submitName()}>
                  {naming.mode === "rename" ? "名前を変える" : "作る"}
                </Button>
              </View>
            </View>
          ) : null}

          <View style={{ borderWidth: 1, borderColor: t.cardBorder, borderRadius: 8 }}>
            {dir ? (
              <Pressable onPress={() => void go(parentPath(dir))} style={({ pressed }) => [{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 10 }, pressed && { backgroundColor: t.hover }]}>
                <ArrowLeft size={16} color={t.subtle} />
                <Text style={{ fontSize: 14, color: t.subtle }}>上のフォルダ</Text>
              </Pressable>
            ) : null}
            {listing?.entries.map((e, i) => {
              const path = joinPath(dir, e.name);
              const shareInfo = shares.find((x) => x.folder === path);
              const Icon = e.kind === "dir" ? Folder : e.kind === "link" ? Link2 : FileIcon;
              return (
                <View key={e.name} style={[{ flexDirection: "row", alignItems: "center" }, (i > 0 || dir) && { borderTopWidth: 1, borderColor: t.cardBorder }]}>
                  <Pressable onPress={() => void open(e)} style={({ pressed }) => [{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 12, paddingVertical: 10 }, pressed && { backgroundColor: t.hover }]}>
                    <Icon size={16} color={e.kind === "dir" ? "#0284c7" : t.subtle} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text numberOfLines={1} style={{ fontSize: 14, color: t.text }}>
                        {e.name}
                      </Text>
                      <Text style={{ fontSize: 12, color: t.subtle }}>
                        {e.kind === "file" ? `${fileSize(e.size)} · ` : ""}
                        {when(e.modifiedAt)}
                      </Text>
                      {shareInfo ? <Text style={{ fontSize: 12, color: t.subtle }}>{shareSummary(shareInfo, bots)}</Text> : null}
                    </View>
                  </Pressable>
                  {shareInfo ? (
                    <Pressable onPress={() => setEditing(shareInfo)} hitSlop={4} style={iconButton} accessibilityLabel={`${e.name} の共有を変える`}>
                      <Users size={16} color={t.subtle} />
                    </Pressable>
                  ) : null}
                  {e.kind !== "dir" ? (
                    <Pressable onPress={() => void share(path)} disabled={!!sharing} hitSlop={4} style={iconButton} accessibilityLabel={`${e.name} を保存・共有`}>
                      {sharing === path ? <ActivityIndicator size="small" /> : <Download size={16} color={t.subtle} />}
                    </Pressable>
                  ) : null}
                  <Pressable onPress={() => startNaming({ mode: "rename", entry: e })} hitSlop={4} style={iconButton} accessibilityLabel={`${e.name} の名前を変える`}>
                    <Pencil size={16} color={t.subtle} />
                  </Pressable>
                  <Pressable onPress={() => void remove(e)} hitSlop={4} style={[iconButton, { marginRight: 4 }]} accessibilityLabel={`${e.name} を削除`}>
                    <Trash2 size={16} color={t.danger} />
                  </Pressable>
                </View>
              );
            })}
            {listing && listing.entries.length === 0 ? <Hint style={{ textAlign: "center", paddingVertical: 20 }}>空のフォルダです</Hint> : null}
          </View>
          {listing?.truncated ? <Hint small>多すぎるため、一部だけを表示しています</Hint> : null}
        </>
      )}
    </Modal>
  );
}
