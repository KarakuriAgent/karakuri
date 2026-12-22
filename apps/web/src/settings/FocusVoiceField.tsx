import { useEffect, useRef, useState } from "react";
import { Mic, Play, RefreshCw, Square, Trash2, Upload } from "lucide-react";
import { FOCUS_VOICE_MAX_SECONDS, FOCUS_VOICE_RATE, FOCUS_VOICE_RECORD_SECONDS } from "@karakuri/client";
import { useFocusVoices } from "@karakuri/client/react";
import { webVoiceAudio } from "../chat/useVoiceCall";
import { Badge, Button, Field, Input, Select } from "../components/ui";
import { api } from "../lib/api";
import { useApp } from "../lib/store";

const toFile = (wav: Uint8Array<ArrayBuffer>) => new Blob([wav], { type: "audio/wav" });

async function decode(file: File) {
  const buf = await new OfflineAudioContext(1, 1, FOCUS_VOICE_RATE).decodeAudioData(await file.arrayBuffer());
  return { channels: Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i)), sampleRate: buf.sampleRate };
}

/** 通話で追う声（Focus mode）を選び、録音かファイルから登録する */
export function FocusVoiceField({ value, onChange }: { value: string; onChange(id: string): void }) {
  const { report } = useApp();
  const f = useFocusVoices({ audio: webVoiceAudio, toFile });
  const [name, setName] = useState("");
  const player = useRef<HTMLAudioElement | null>(null);
  const voices = f.state?.voices ?? [];
  const others = [...new Set([...(f.state?.otherVoices ?? []), ...(value && !voices.some((v) => v.id === value) ? [value] : [])])];

  useEffect(() => () => player.current?.pause(), []);

  const play = async (load: () => Blob | Promise<Blob>) => {
    try {
      player.current?.pause();
      const url = URL.createObjectURL(await load());
      const audio = new Audio(url);
      player.current = audio;
      audio.onended = audio.onerror = () => URL.revokeObjectURL(url);
      await audio.play();
    } catch (e) {
      report(e);
    }
  };

  const register = async () => {
    const v = await f.register(name);
    if (!v) return;
    setName("");
    onChange(v.id);
  };

  return (
    <div className="space-y-3">
      <Field label="注目する声（Focus mode・任意）" hint="選んだ人の声だけを聞き取りやすくします。選んだら、下の「保存」を押してください">
        <Select value={value} onChange={(e) => onChange(e.target.value)} className="max-w-sm">
          <option value="">指定しない（全員の声を聞き取る）</option>
          {voices.map((v) => (
            <option key={v.id} value={v.id}>{v.name}</option>
          ))}
          {others.map((v) => (
            <option key={v} value={v}>{f.state ? `${v}（speech.cpp に直接登録）` : "読み込み中…"}</option>
          ))}
        </Select>
      </Field>

      <div className="space-y-3 rounded-xl border border-zinc-200 p-3.5 dark:border-zinc-800">
        {voices.length > 0 && (
          <ul className="space-y-1.5">
            {voices.map((v) => (
              <li key={v.id} className="flex items-center gap-2 text-sm">
                <span className="min-w-0 truncate">{v.name}</span>
                <span className="shrink-0 text-xs text-zinc-500">{v.durationSeconds} 秒</span>
                {f.state?.connected && !v.loaded && <Badge tone="amber">再起動待ち</Badge>}
                <span className="ml-auto flex shrink-0 gap-1">
                  <Button size="sm" variant="ghost" aria-label={`${v.name} を聴く`} icon={<Play className="size-3.5" />} onClick={() => void play(() => api.focusVoiceAudio(v.id))} />
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`${v.name} を削除`}
                    icon={<Trash2 className="size-3.5" />}
                    onClick={async () => {
                      if (confirm(`声「${v.name}」を削除しますか？`) && (await f.remove(v)) && value === v.id) onChange("");
                    }}
                  />
                </span>
              </li>
            ))}
          </ul>
        )}

        {f.state?.restartRequired && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
            <span>声の登録・削除は、speech.cpp を再起動すると反映されます</span>
            {f.state.canRestart && (
              <Button size="sm" icon={<RefreshCw className="size-3.5" />} loading={f.busy === "restart"} onClick={() => void f.restart()}>
                speech.cpp を再起動
              </Button>
            )}
          </div>
        )}

        <p className="text-xs text-zinc-500">
          声を追加：本人の声だけが入った、5〜{FOCUS_VOICE_RECORD_SECONDS} 秒ほどの音声が向いています（最長 {FOCUS_VOICE_MAX_SECONDS} 秒）
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {f.recording !== undefined ? (
            <Button size="sm" variant="danger" icon={<Square className="size-3.5" />} onClick={f.stopRecording}>
              録音を止める（{f.recording} / {FOCUS_VOICE_RECORD_SECONDS} 秒）
            </Button>
          ) : (
            <>
              <Button size="sm" icon={<Mic className="size-3.5" />} disabled={!!f.busy} onClick={() => void f.startRecording()}>
                録音する
              </Button>
              <label className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-zinc-300 px-2.5 py-1 text-xs font-medium hover:bg-zinc-50 dark:border-zinc-700 dark:hover:bg-zinc-800 ${f.busy ? "pointer-events-none opacity-50" : ""}`}>
                <Upload className="size-3.5" />
                ファイルを選ぶ
                <input
                  type="file"
                  accept="audio/*"
                  className="sr-only"
                  disabled={!!f.busy}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    // 同じファイルをもう一度選べるようにする
                    e.target.value = "";
                    if (file) void f.openFile(() => decode(file));
                  }}
                />
              </label>
            </>
          )}
        </div>

        {f.draft && (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <Field label={`名前（${f.draft.seconds.toFixed(1)} 秒の音声）`} className="flex-1">
              <Input
                value={name}
                maxLength={50}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && name.trim() && !f.busy && void register()}
                placeholder="自分の声"
              />
            </Field>
            <div className="flex gap-2">
              <Button icon={<Play className="size-4" />} onClick={() => void play(() => toFile(f.draft!.wav))}>聴く</Button>
              <Button variant="ghost" onClick={f.discard}>やめる</Button>
              <Button variant="primary" loading={f.busy === "add"} disabled={!name.trim()} onClick={() => void register()}>登録</Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
