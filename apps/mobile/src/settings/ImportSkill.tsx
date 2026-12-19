// Web の settings/ImportSkill.tsx を移したもの
import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { fileSize, validSkillName, type RemoteSkillView, type SkillPreview } from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { Button, Checkbox, Field, Hint, Input, Modal, mono, Txt } from "../ui/kit";
import { useTheme } from "../ui/theme";

/** サーバーが配るスキルの中身を見せてから、手元に取り込む */
export function ImportSkill({ providerId, from, skill, onClose, onDone }: { providerId: string; from: string; skill: RemoteSkillView; onClose(): void; onDone(): void }) {
  const { api } = useClient();
  const { skills, reloadConfig, toast, report } = useApp();
  const t = useTheme();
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

  const amber = { fontSize: 14, lineHeight: 20, color: t.tones.amber.fg } as const;

  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={replace ? `「${skill.local}」を新しくする` : "スキルを取り込む"}
      footer={
        <Button variant="primary" loading={busy} disabled={!view || !read || taken || !validSkillName(name)} onPress={() => void submit()}>
          {replace ? "入れ替える" : "取り込む"}
        </Button>
      }
    >
      <Hint>「{from}」が配っている手順書です。選んだ Bot は、この手順に従って動きます。取り込んだ後にサーバー側で変わっても、ここで入れ替えるまで手元のものは変わりません。</Hint>
      {!view ? (
        <Hint>中身を読み込んでいます…</Hint>
      ) : (
        <>
          {!replace && (
            <Field label="名前" hint={taken ? "この名前はもう使われています" : "英小文字・数字・- の 64 文字まで"}>
              <Input style={{ fontFamily: mono }} autoCapitalize="none" autoCorrect={false} value={name} onChangeText={setName} />
            </Field>
          )}
          <Txt>{view.description}</Txt>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {view.files.map((f) => {
              const on = f.path === file;
              return (
                <Pressable
                  key={f.path}
                  accessibilityState={{ selected: on }}
                  onPress={() => setFile(f.path)}
                  style={{ borderRadius: 8, paddingHorizontal: 8, paddingVertical: 4, backgroundColor: on ? t.primary : t.surface }}
                >
                  <Text style={{ fontFamily: mono, fontSize: 12, lineHeight: 16, color: on ? t.onPrimary : t.text }}>
                    {f.path}（{fileSize(f.size)}）
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <ScrollView style={{ maxHeight: 320, borderRadius: 8, backgroundColor: t.side }} contentContainerStyle={{ padding: 12 }} nestedScrollEnabled>
            <Text selectable style={{ fontFamily: mono, fontSize: 12, lineHeight: 16, color: t.text }}>
              {shown?.text ?? "文字のファイルではないので、表示できません"}
            </Text>
          </ScrollView>
          {view.scripts && <Text style={amber}>スクリプトが付いています。コマンドを実行できる Bot に選ぶと、囲いの中で動かせます。</Text>}
          {!!view.edited?.length && <Text style={amber}>手元で変えたところは消えます：{view.edited.join("、")}</Text>}
          <Checkbox label="中身を確かめました" checked={read} onChange={setRead} />
        </>
      )}
    </Modal>
  );
}
