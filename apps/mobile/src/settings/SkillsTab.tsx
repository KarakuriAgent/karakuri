// Web の settings/SkillsTab.tsx を移したもの
import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import * as DocumentPicker from "expo-document-picker";
import { File as FsFile } from "expo-file-system";
import { ArrowLeft, FileText, FileUp, PencilLine, Plus, RefreshCw, Trash2, Upload } from "lucide-react-native";
import { fileSize, newSkill, skillName, validSkillName, type SkillDetail } from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { Badge, Button, Card, confirmAsk, EmptyState, Field, Hint, Input, Modal, mono, Textarea, Txt } from "../ui/kit";
import { useTheme } from "../ui/theme";

const NAME_HINT = "英小文字・数字・- の 64 文字まで。後から変えられません";

/** 選んだファイル。Android ではフォルダを選べないので、選んだものをフォルダのすぐ下に置く */
interface PickedFile {
  path: string;
  size: number;
  file: FsFile;
}

/** 送る前に除くもの（packages/client の folderFiles と同じ） */
const ignored = (name: string) => name.startsWith(".");

/** ファイルを選ぶ画面を出す。やめたら空 */
async function pickFiles(multiple: boolean): Promise<PickedFile[]> {
  const r = await DocumentPicker.getDocumentAsync({ multiple, copyToCacheDirectory: true });
  return (r.assets ?? []).filter((a) => !ignored(a.name)).map((a) => ({ path: a.name, size: a.size ?? 0, file: new FsFile(a.uri) }));
}

/** SKILL.md の先頭の name: を、名前の候補にする */
const nameInSkill = (text: string) => /^---\r?\n[\s\S]*?^name:\s*["']?([^"'\r\n]+)/m.exec(text)?.[1]?.trim() ?? "";

export function SkillsTab() {
  const { skills, skillsRoot, reloadConfig, report } = useApp();
  const t = useTheme();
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
    <View style={{ gap: 16 }}>
      <View style={{ gap: 12 }}>
        <Hint>
          置き場所：<Text style={{ fontFamily: mono, fontSize: 12 }}>{skillsRoot}</Text>
        </Hint>
        <View style={{ flexDirection: "row", gap: 8 }}>
          <Button icon={RefreshCw} loading={busy} onPress={() => void reload()}>
            再読み込み
          </Button>
          <Button variant="primary" icon={Plus} onPress={() => setAdding(true)}>
            追加
          </Button>
        </View>
      </View>
      {skills.length === 0 && <EmptyState title="スキルがありません">追加すると、Bot の編集画面で選べるようになります。Bot は、当てはまる依頼を受けたときに手順書を読んで従います。</EmptyState>}
      {skills.map((s, i) => (
        <Card key={`${s.name}-${i}`} padding={0}>
          <Pressable onPress={() => setEditing(s.name)} style={({ pressed }) => ({ padding: 16, gap: 4, borderRadius: 12, backgroundColor: pressed ? t.hover : "transparent" })}>
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
              <Txt style={{ fontSize: 16, lineHeight: 24, fontWeight: "500" }}>{s.name}</Txt>
              {s.error && <Badge tone="amber">使えません</Badge>}
              {s.scripts && <Badge>スクリプト付き</Badge>}
              {s.from && <Badge>{s.from}から</Badge>}
              {s.usedBy.map((n, j) => (
                <Badge key={j} tone="blue">
                  {n}
                </Badge>
              ))}
            </View>
            <Text numberOfLines={2} style={{ fontSize: 14, lineHeight: 20, color: s.error ? t.tones.amber.fg : t.subtle }}>
              {s.error ?? s.description}
            </Text>
          </Pressable>
        </Card>
      ))}
      {adding && <AddSkill onClose={() => setAdding(false)} />}
      {editing && <EditSkill name={editing} onClose={() => setEditing(null)} />}
    </View>
  );
}

function AddSkill({ onClose }: { onClose(): void }) {
  const { api } = useClient();
  const { skills, reloadConfig, toast, report } = useApp();
  const t = useTheme();
  const [mode, setMode] = useState<"files" | "write" | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<PickedFile[]>();
  const [busy, setBusy] = useState(false);

  const pick = async () => {
    const files = await pickFiles(true);
    if (!files.length) return;
    const main = files.find((f) => f.path === "SKILL.md");
    if (!main) return toast("選んだファイルに SKILL.md がありません", "error");
    setPicked(files);
    setName(skillName(nameInSkill(await main.file.text().catch(() => ""))));
    setMode("files");
  };
  const taken = skills.some((s) => s.name === name);
  const ready = validSkillName(name) && !taken && (mode === "files" ? !!picked : !!description.trim() && !!text.trim());

  const submit = async () => {
    setBusy(true);
    try {
      if (mode === "files") await api.uploadSkill(name, picked!.map((f) => ({ path: f.path, file: f.file })));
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
            <Button style={{ marginRight: "auto" }} icon={ArrowLeft} disabled={busy} onPress={() => setMode(null)}>
              戻る
            </Button>
            <Button variant="primary" loading={busy} disabled={!ready} onPress={() => void submit()}>
              追加
            </Button>
          </>
        )
      }
    >
      {!mode && (
        <View style={{ gap: 12 }}>
          {(
            [
              [FileUp, "ファイルを選ぶ", "SKILL.md と付属のファイルを選んで追加します", () => void pick().catch(report)],
              [PencilLine, "新しく書く", "名前・説明・手順だけで作ります", () => setMode("write")],
            ] as const
          ).map(([Icon, title, desc, go]) => (
            <Pressable key={title} onPress={go} style={({ pressed }) => ({ borderWidth: 1, borderColor: t.cardBorder, borderRadius: 12, padding: 16, gap: 4, backgroundColor: pressed ? t.hover : "transparent" })}>
              <Icon size={20} color={t.subtle} />
              <Txt style={{ marginTop: 4, fontSize: 16, lineHeight: 24, fontWeight: "500" }}>{title}</Txt>
              <Hint>{desc}</Hint>
            </Pressable>
          ))}
          <Hint small>選んだファイルは、スキルのフォルダのすぐ下に置きます。中にフォルダがあるスキルは、Web の画面で追加してください。</Hint>
        </View>
      )}
      {mode && (
        <Field label="名前" hint={taken ? "この名前はもう使われています" : NAME_HINT}>
          <Input value={name} onChangeText={setName} placeholder="weekly-report" autoCapitalize="none" autoCorrect={false} style={{ fontFamily: mono }} />
        </Field>
      )}
      {mode === "files" && picked && (
        <>
          <Hint>
            {picked.length} ファイル（{fileSize(picked.reduce((n, f) => n + f.size, 0))}）
          </Hint>
          {/* max-h-60 で、中だけ流す */}
          <ScrollView style={{ maxHeight: 240, borderRadius: 8, backgroundColor: t.secondaryHover }} contentContainerStyle={{ padding: 12 }} nestedScrollEnabled>
            {picked.map((f) => (
              <Text key={f.path} style={{ fontFamily: mono, fontSize: 12, lineHeight: 16, color: t.text }}>
                {f.path}
              </Text>
            ))}
          </ScrollView>
          <Hint>外から入手したものは、中身を読んでから追加してください。選んだ Bot は、この手順に従って動きます。</Hint>
        </>
      )}
      {mode === "write" && (
        <>
          <Field label="説明" hint="Bot はこの 1 行を見て、読むかどうかを決めます。「何を・どんなときに」を短く書きます">
            <Input value={description} maxLength={1024} onChangeText={setDescription} placeholder="週報を書く。「今週のまとめ」を頼まれたときに使う" />
          </Field>
          <Field label="手順">
            <Textarea rows={14} value={text} onChangeText={setText} placeholder={"1. 今週の予定と、終わったことを確認する\n2. …"} />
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

/** Web の prompt()。Android には Alert.prompt がないので、小さな入力の画面を出す */
function AskPath({ title, initial = "", onSubmit, onClose }: { title: string; initial?: string; onSubmit(v: string): void; onClose(): void }) {
  const [value, setValue] = useState(initial);
  const go = () => {
    const v = value.trim();
    if (v) onSubmit(v);
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={title}
      footer={
        <>
          <Button onPress={onClose}>キャンセル</Button>
          <Button variant="primary" disabled={!value.trim()} onPress={go}>
            OK
          </Button>
        </>
      }
    >
      <Input value={value} onChangeText={setValue} autoFocus autoCapitalize="none" autoCorrect={false} placeholder="references/example.md" style={{ fontFamily: mono }} onSubmitEditing={go} returnKeyType="done" />
    </Modal>
  );
}

function EditSkill({ name, onClose }: { name: string; onClose(): void }) {
  const { api } = useClient();
  const { reloadConfig, toast, report } = useApp();
  const t = useTheme();
  const [skill, setSkill] = useState<SkillDetail>();
  const [content, setContent] = useState("");
  const [file, setFile] = useState<OpenFile>();
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  /** 場所を聞いている間。submit に答えを渡す */
  const [asking, setAsking] = useState<{ title: string; initial?: string; submit(path: string): void }>();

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
  const discard = async (dirty: boolean, go: () => void) => {
    if (!dirty || (await confirmAsk("保存していない変更があります。破棄しますか？", { ok: "破棄", destructive: true }))) go();
  };
  const close = () => void discard(mainDirty || fileDirty, onClose);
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
        const r = await api.putSkillFile(name, file.path, draft, file.etag);
        setFile({ path: file.path, text: draft, etag: r.headers.get("etag") ?? undefined });
        await refresh();
      } else {
        show(await api.updateSkill(name, content, skill!.revision));
        await reloadConfig();
      }
      toast("保存しました", "success");
    });
  const addFile = (path: string) => {
    if (skill!.files.some((f) => f.path === path)) return toast("同じ名前のファイルがあります", "error");
    setAsking(undefined);
    void run(async () => {
      await api.putSkillFile(name, path, "");
      await refresh();
      const f = await api.skillFile(name, path);
      setFile({ path, ...f });
      setDraft("");
    });
  };
  /** path があればそのファイルを置き換える。なければ置く場所を聞く */
  const choose = async (path?: string) => {
    const [f] = await pickFiles(false);
    if (!f) return;
    if (path) return send(path, f);
    setAsking({
      title: "置く場所",
      initial: f.path,
      submit: async (to) => {
        setAsking(undefined);
        if (skill!.files.some((x) => x.path === to) && !(await confirmAsk(`${to} を置き換えますか？`, { ok: "置き換える" }))) return;
        send(to, f);
      },
    });
  };
  const send = (path: string, f: PickedFile) =>
    void run(async () => {
      await api.putSkillFile(name, path, await f.file.bytes());
      await refresh();
      if (file) setFile(undefined);
      toast("保存しました", "success");
    });
  const removeFile = async () => {
    if (!(await confirmAsk(`${file!.path} を削除しますか？元に戻せません。`, { ok: "削除", destructive: true }))) return;
    void run(async () => {
      await api.deleteSkillFile(name, file!.path);
      setFile(undefined);
      await refresh();
    });
  };
  const remove = async () => {
    if (!(await confirmAsk(`スキル「${name}」を、付属のファイルごと削除しますか？元に戻せません。`, { ok: "削除", destructive: true }))) return;
    void run(async () => {
      await api.deleteSkill(name);
      await reloadConfig();
      onClose();
    });
  };

  return (
    <Modal
      open
      wide
      onClose={close}
      title={file ? `${name} / ${file.path}` : name}
      footer={
        <>
          <Button style={{ marginRight: "auto" }} variant="danger" icon={Trash2} iconSize={14} disabled={busy || !skill} onPress={() => void (file ? removeFile() : remove())}>
            削除
          </Button>
          {file ? (
            <Button icon={ArrowLeft} onPress={() => void discard(fileDirty, () => setFile(undefined))}>
              戻る
            </Button>
          ) : (
            <Button onPress={close}>閉じる</Button>
          )}
          <Button variant="primary" loading={busy} disabled={!(file ? fileDirty : mainDirty)} onPress={() => void save()}>
            保存
          </Button>
        </>
      }
    >
      {!skill ? (
        <Hint>読み込んでいます…</Hint>
      ) : file ? (
        file.text === undefined ? (
          <View style={{ gap: 12 }}>
            <Hint>文字のファイルではないので、ここでは編集できません。</Hint>
            <Button style={{ alignSelf: "flex-start" }} icon={Upload} disabled={busy} onPress={() => void choose(file.path).catch(report)}>
              別のファイルに置き換える
            </Button>
          </View>
        ) : (
          <Textarea rows={22} value={draft} onChangeText={setDraft} style={{ fontFamily: mono, fontSize: 12 }} autoCapitalize="none" autoCorrect={false} spellCheck={false} accessibilityLabel={file.path} />
        )
      ) : (
        <>
          {skill.error && <Text style={{ borderRadius: 8, backgroundColor: t.tones.amber.bg, color: t.tones.amber.fg, paddingHorizontal: 12, paddingVertical: 8, fontSize: 14, lineHeight: 20 }}>{skill.error}</Text>}
          <Field label="SKILL.md" hint="先頭の --- の間に、Bot に見せる説明（description）を書きます。直した内容は、Bot が次に読んだときから使われます">
            <Textarea rows={16} value={content} onChangeText={setContent} style={{ fontFamily: mono, fontSize: 12 }} autoCapitalize="none" autoCorrect={false} spellCheck={false} />
          </Field>
          <View style={{ gap: 8 }}>
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <Text style={{ fontSize: 13, lineHeight: 19, fontWeight: "500", color: t.label }}>付属のファイル（{skill.files.length}）</Text>
              <View style={{ flexDirection: "row", gap: 8 }}>
                <Button size="sm" icon={Plus} disabled={busy} onPress={() => setAsking({ title: "追加するファイルの場所（例：references/example.md）", submit: addFile })}>
                  新しく書く
                </Button>
                <Button size="sm" icon={Upload} disabled={busy} onPress={() => void choose().catch(report)}>
                  ファイルを選ぶ
                </Button>
              </View>
            </View>
            {skill.files.length > 0 && (
              <ScrollView style={{ maxHeight: 240, borderWidth: 1, borderColor: t.cardBorder, borderRadius: 8 }} nestedScrollEnabled>
                {skill.files.map((f) => (
                  <Pressable
                    key={f.path}
                    disabled={busy}
                    onPress={() => void open(f.path)}
                    style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: pressed ? t.secondaryHover : "transparent" })}
                  >
                    <FileText size={14} color={t.placeholder} />
                    <Text style={{ flex: 1, fontFamily: mono, fontSize: 12, lineHeight: 16, color: t.text }}>{f.path}</Text>
                    <Text style={{ fontSize: 12, lineHeight: 16, color: t.subtle }}>{fileSize(f.size)}</Text>
                  </Pressable>
                ))}
              </ScrollView>
            )}
          </View>
        </>
      )}
      {asking && <AskPath title={asking.title} initial={asking.initial} onSubmit={asking.submit} onClose={() => setAsking(undefined)} />}
    </Modal>
  );
}
