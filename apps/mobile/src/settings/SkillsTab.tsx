// Web の settings/SkillsTab.tsx を移したもの
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { ArrowLeft, FileText, Plus, RefreshCw, Trash2 } from "lucide-react-native";
import { fileSize, newSkill, validSkillName, type SkillDetail } from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { Badge, Button, Card, confirmAsk, EmptyState, Field, Hint, Input, Modal, mono, Textarea, Txt } from "../ui/kit";
import { useTheme } from "../ui/theme";

const NAME_HINT = "英小文字・数字・- の 64 文字まで。後から変えられません";
const UPLOAD_HINT = "ファイルからの取り込みは Web の画面で行ってください。";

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
              <Txt style={{ fontWeight: "500" }}>{s.name}</Txt>
              {s.error && <Badge tone="amber">使えません</Badge>}
              {s.scripts && <Badge>スクリプト付き</Badge>}
              {s.from && <Badge>{s.from}から</Badge>}
              {s.usedBy.map((n, j) => (
                <Badge key={j} tone="blue">
                  {n}
                </Badge>
              ))}
            </View>
            <Text numberOfLines={2} style={{ fontSize: 14, lineHeight: 20, color: s.error ? t.tones.amber.fg : t.muted }}>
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

/** Web ではフォルダからも選べる。アプリでは「新しく書く」だけ */
function AddSkill({ onClose }: { onClose(): void }) {
  const { api } = useClient();
  const { skills, reloadConfig, toast, report } = useApp();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  const taken = skills.some((s) => s.name === name);
  const ready = validSkillName(name) && !taken && !!description.trim() && !!text.trim();

  const submit = async () => {
    setBusy(true);
    try {
      await api.createSkill(name, newSkill(name, description, text));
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
        <Button variant="primary" loading={busy} disabled={!ready} onPress={() => void submit()}>
          追加
        </Button>
      }
    >
      <Hint small>SKILL.md の入ったフォルダの{UPLOAD_HINT}</Hint>
      <Field label="名前" hint={taken ? "この名前はもう使われています" : NAME_HINT}>
        <Input value={name} onChangeText={setName} placeholder="weekly-report" autoCapitalize="none" autoCorrect={false} style={{ fontFamily: mono }} />
      </Field>
      <Field label="説明" hint="Bot はこの 1 行を見て、読むかどうかを決めます。「何を・どんなときに」を短く書きます">
        <Input value={description} maxLength={1024} onChangeText={setDescription} placeholder="週報を書く。「今週のまとめ」を頼まれたときに使う" />
      </Field>
      <Field label="手順">
        <Textarea rows={14} value={text} onChangeText={setText} placeholder={"1. 今週の予定と、終わったことを確認する\n2. …"} />
      </Field>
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
function AskPath({ title, onSubmit, onClose }: { title: string; onSubmit(v: string): void; onClose(): void }) {
  const [value, setValue] = useState("");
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
  const [asking, setAsking] = useState(false);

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
    setAsking(false);
    void run(async () => {
      await api.putSkillFile(name, path, "");
      await refresh();
      const f = await api.skillFile(name, path);
      setFile({ path, ...f });
      setDraft("");
    });
  };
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
          <Button style={{ marginRight: "auto" }} variant="danger" icon={Trash2} disabled={busy || !skill} onPress={() => void (file ? removeFile() : remove())}>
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
            <Hint small>別のファイルに置き換えるときは、{UPLOAD_HINT}</Hint>
          </View>
        ) : (
          <Textarea rows={22} value={draft} onChangeText={setDraft} style={{ fontFamily: mono, fontSize: 12 }} autoCapitalize="none" autoCorrect={false} spellCheck={false} accessibilityLabel={file.path} />
        )
      ) : (
        <>
          {skill.error && <Text style={{ borderRadius: 8, backgroundColor: t.tones.amber.bg, color: t.tones.amber.fg, paddingHorizontal: 12, paddingVertical: 8, fontSize: 14 }}>{skill.error}</Text>}
          <Field label="SKILL.md" hint="先頭の --- の間に、Bot に見せる説明（description）を書きます。直した内容は、Bot が次に読んだときから使われます">
            <Textarea rows={16} value={content} onChangeText={setContent} style={{ fontFamily: mono, fontSize: 12 }} autoCapitalize="none" autoCorrect={false} spellCheck={false} />
          </Field>
          <View style={{ gap: 8 }}>
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <Text style={{ fontSize: 13, fontWeight: "500", color: t.label }}>付属のファイル（{skill.files.length}）</Text>
              <Button size="sm" icon={Plus} disabled={busy} onPress={() => setAsking(true)}>
                新しく書く
              </Button>
            </View>
            <Hint small>{UPLOAD_HINT}</Hint>
            {skill.files.length > 0 && (
              <View style={{ borderWidth: 1, borderColor: t.cardBorder, borderRadius: 8, overflow: "hidden" }}>
                {skill.files.map((f) => (
                  <Pressable
                    key={f.path}
                    disabled={busy}
                    onPress={() => void open(f.path)}
                    style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: pressed ? t.hover : "transparent" })}
                  >
                    <FileText size={14} color={t.placeholder} />
                    <Text style={{ flex: 1, fontFamily: mono, fontSize: 12, color: t.text }}>{f.path}</Text>
                    <Text style={{ fontSize: 12, color: t.muted }}>{fileSize(f.size)}</Text>
                  </Pressable>
                ))}
              </View>
            )}
          </View>
        </>
      )}
      {asking && <AskPath title="追加するファイルの場所（例：references/example.md）" onSubmit={addFile} onClose={() => setAsking(false)} />}
    </Modal>
  );
}
