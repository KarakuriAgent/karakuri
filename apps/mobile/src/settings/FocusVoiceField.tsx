// Web の settings/FocusVoiceField.tsx を移したもの
import { useEffect, useMemo, useState } from "react";
import { View } from "react-native";
import * as DocumentPicker from "expo-document-picker";
import { File as FsFile, Paths } from "expo-file-system";
import { Mic, Play, RefreshCw, Square, Trash2, Upload } from "lucide-react-native";
import { FOCUS_VOICE_MAX_SECONDS, FOCUS_VOICE_RATE, FOCUS_VOICE_RECORD_SECONDS } from "@karakuri/client";
import { useApp, useClient, useFocusVoices } from "@karakuri/client/react";
import { playAudio, stopAudio } from "../platform/audio";
import { decodeAudioFile, mobileVoiceAudio } from "../platform/voice";
import { Badge, Button, confirmAsk, Field, Hint, Input, Select, Txt } from "../ui/kit";
import { useTheme } from "../ui/theme";

/** React Native の Blob は手元のバイト列から作れないので、キャッシュのファイルにして渡す */
function toFile(wav: Uint8Array<ArrayBuffer>): Blob {
  const file = new FsFile(Paths.cache, "focus-voice.wav");
  file.create({ overwrite: true });
  file.write(wav);
  return file as unknown as Blob;
}

/** 通話で追う声（Focus mode）を選び、録音かファイルから登録する */
export function FocusVoiceField({ value, onChange }: { value: string; onChange(id: string): void }) {
  const { api } = useClient();
  const { report } = useApp();
  const t = useTheme();
  // 録音だけに使うので、つなぎ先は要らない
  const audio = useMemo(() => mobileVoiceAudio("", () => ({})), []);
  const f = useFocusVoices({ audio, toFile });
  const [name, setName] = useState("");
  const voices = f.state?.voices ?? [];
  const others = [...new Set([...(f.state?.otherVoices ?? []), ...(value && !voices.some((v) => v.id === value) ? [value] : [])])];

  useEffect(() => stopAudio, []);

  const play = async (load: () => Blob | Promise<Blob>) => {
    try {
      await playAudio(await load());
    } catch (e) {
      report(e);
    }
  };

  const pick = async () => {
    const picked = await DocumentPicker.getDocumentAsync({ type: "audio/*", copyToCacheDirectory: true });
    const asset = picked.canceled ? undefined : picked.assets?.[0];
    if (asset) await f.openFile(() => decodeAudioFile(asset.uri, FOCUS_VOICE_RATE));
  };

  const register = async () => {
    const v = await f.register(name);
    if (!v) return;
    setName("");
    onChange(v.id);
  };

  return (
    <View style={{ gap: 12 }}>
      <Field label="注目する声（Focus mode・任意）" hint="選んだ人の声だけを聞き取りやすくします。選んだら、下の「保存」を押してください">
        <Select
          title="注目する声"
          value={value}
          options={[
            { value: "", label: "指定しない（全員の声を聞き取る）" },
            ...voices.map((v) => ({ value: v.id, label: v.name })),
            ...others.map((v) => ({ value: v, label: f.state ? `${v}（speech.cpp に直接登録）` : "読み込み中…" })),
          ]}
          onChange={onChange}
        />
      </Field>

      <View style={{ borderWidth: 1, borderColor: t.cardBorder, borderRadius: 12, padding: 14, gap: 12 }}>
        {voices.map((v) => (
          <View key={v.id} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <View style={{ flex: 1, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
              <Txt>{v.name}</Txt>
              <Hint small>{v.durationSeconds} 秒</Hint>
              {f.state?.connected && !v.loaded && <Badge tone="amber">再起動待ち</Badge>}
            </View>
            <Button size="sm" variant="ghost" icon={Play} accessibilityLabel={`${v.name} を聴く`} onPress={() => void play(() => api.focusVoiceAudio(v.id))} />
            <Button
              size="sm"
              variant="ghost"
              icon={Trash2}
              accessibilityLabel={`${v.name} を削除`}
              onPress={async () => {
                if ((await confirmAsk(`声「${v.name}」を削除しますか？`, { ok: "削除", destructive: true })) && (await f.remove(v)) && value === v.id) onChange("");
              }}
            />
          </View>
        ))}

        {f.state?.restartRequired && (
          <View style={{ gap: 8 }}>
            <Hint small>声の登録・削除は、speech.cpp を再起動すると反映されます</Hint>
            {f.state.canRestart && (
              <Button size="sm" icon={RefreshCw} loading={f.busy === "restart"} onPress={() => void f.restart()}>
                speech.cpp を再起動
              </Button>
            )}
          </View>
        )}

        <Hint small>
          声を追加：本人の声だけが入った、5〜{FOCUS_VOICE_RECORD_SECONDS} 秒ほどの音声が向いています（最長 {FOCUS_VOICE_MAX_SECONDS} 秒）
        </Hint>
        {f.recording !== undefined ? (
          <Button size="sm" variant="danger" icon={Square} onPress={f.stopRecording}>
            {`録音を止める（${f.recording} / ${FOCUS_VOICE_RECORD_SECONDS} 秒）`}
          </Button>
        ) : (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Button size="sm" icon={Mic} disabled={!!f.busy} onPress={() => { stopAudio(); void f.startRecording(); }}>
              録音する
            </Button>
            <Button size="sm" icon={Upload} disabled={!!f.busy} onPress={() => void pick()}>
              ファイルを選ぶ
            </Button>
          </View>
        )}

        {f.draft && (
          <View style={{ gap: 8 }}>
            <Field label={`名前（${f.draft.seconds.toFixed(1)} 秒の音声）`}>
              <Input value={name} maxLength={50} onChangeText={setName} placeholder="自分の声" />
            </Field>
            <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}>
              <Button icon={Play} onPress={() => void play(() => toFile(f.draft!.wav))}>聴く</Button>
              <Button variant="ghost" onPress={f.discard}>やめる</Button>
              <Button variant="primary" loading={f.busy === "add"} disabled={!name.trim()} onPress={() => void register()}>登録</Button>
            </View>
          </View>
        )}
      </View>
    </View>
  );
}
