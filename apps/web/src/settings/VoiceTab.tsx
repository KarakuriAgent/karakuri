import { useEffect, useRef, useState } from "react";
import { CheckCircle2, ExternalLink, Volume2, XCircle } from "lucide-react";
import {
  modelsForTask,
  providersForTask,
  resolveAsrSelectionMeta,
  resolveTtsSelectionMeta,
} from "@karakuri/client";
import { api, type VoiceProviderStatus, type VoiceStatus } from "../lib/api";
import { navigate } from "../lib/router";
import { useApp } from "../lib/store";
import { Badge, Button, Card, Checkbox, Field, Input, numOrUndef, Select, Textarea } from "../components/ui";

const PREVIEW_DEFAULT_TEXT = "こんにちは、音声通話の準備ができました。";

export function VoiceTab() {
  const { settings, voiceStatus, bots, reloadConfig, reloadVoiceStatus, toast, report } = useApp();
  const saved = settings.voice;

  const [enabled, setEnabled] = useState(saved?.enabled ?? false);
  const [asrProviderId, setAsrProviderId] = useState(saved?.asr.providerId ?? voiceStatus?.asrProviderId ?? "");
  const [asrModelId, setAsrModelId] = useState(saved?.asr.modelId ?? voiceStatus?.models?.asr?.id ?? "");
  const [vadEnabled, setVadEnabled] = useState(saved?.asr.vadEnabled ?? true);
  const [silenceMs, setSilenceMs] = useState(String(saved?.asr.silenceDurationMs ?? 500));
  const [threshold, setThreshold] = useState(String(saved?.asr.threshold ?? 0.5));
  const [transcriptMode, setTranscriptMode] = useState<"verbatim" | "intended">(saved?.asr.transcriptMode ?? "verbatim");
  const [focusVoice, setFocusVoice] = useState(saved?.asr.focusVoice ?? "");
  const [autoBotKeywords, setAutoBotKeywords] = useState(saved?.asr.autoBotKeywords ?? true);
  const [customKeywords, setCustomKeywords] = useState((saved?.asr.customKeywords ?? []).join("\n"));

  const [ttsProviderId, setTtsProviderId] = useState(saved?.tts.providerId ?? voiceStatus?.ttsProviderId ?? "");
  const [ttsModelId, setTtsModelId] = useState(saved?.tts.modelId ?? voiceStatus?.models?.tts?.id ?? "");
  const [voice, setVoice] = useState(saved?.tts.voice ?? voiceStatus?.voices[0] ?? "none");
  const [voiceCaption, setVoiceCaption] = useState(saved?.tts.voiceCaption ?? "");
  const [instructions, setInstructions] = useState(saved?.tts.instructions ?? "");
  const [speed, setSpeed] = useState(String(saved?.tts.speed ?? 1));

  const [status, setStatus] = useState<VoiceStatus | undefined>(voiceStatus);
  const [saving, setSaving] = useState(false);
  const [previewText, setPreviewText] = useState(PREVIEW_DEFAULT_TEXT);
  const [previewing, setPreviewing] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    if (voiceStatus) {
      setStatus(voiceStatus);
      if (!asrProviderId && voiceStatus.asrProviderId) setAsrProviderId(voiceStatus.asrProviderId);
      if (!ttsProviderId && voiceStatus.ttsProviderId) setTtsProviderId(voiceStatus.ttsProviderId);
    }
  }, [voiceStatus, asrProviderId, ttsProviderId]);

  useEffect(() => () => { audioRef.current?.pause(); }, []);

  const refreshAll = async () => {
    const [, nextStatus] = await Promise.all([reloadConfig(), reloadVoiceStatus()]);
    if (nextStatus) setStatus(nextStatus);
    return nextStatus;
  };

  const providers: VoiceProviderStatus[] = status?.providers ?? [];
  const asrProviders = providersForTask(providers, "asr");
  const ttsProviders = providersForTask(providers, "tts");
  const asrModels = modelsForTask(status?.availableModels, "asr", asrProviderId || undefined);
  const ttsModels = modelsForTask(status?.availableModels, "tts", ttsProviderId || undefined);
  const asrMeta = resolveAsrSelectionMeta(status, asrProviderId || undefined, asrModelId || undefined);
  const ttsMeta = resolveTtsSelectionMeta(status, ttsProviderId || undefined, ttsModelId || undefined, voice);
  const botNames = bots.map((b) => b.name).filter(Boolean);

  const playPreview = async () => {
    setPreviewing(true);
    try {
      audioRef.current?.pause();
      const blob = await api.previewVoiceTts({
        text: previewText.trim() || PREVIEW_DEFAULT_TEXT,
        ...(ttsProviderId ? { providerId: ttsProviderId } : {}),
        ...(ttsModelId ? { modelId: ttsModelId } : {}),
        tts: {
          ...(ttsProviderId ? { providerId: ttsProviderId } : {}),
          ...(ttsModelId ? { modelId: ttsModelId } : {}),
          voice: voice.trim() || "none",
          ...(voiceCaption.trim() ? { voiceCaption: voiceCaption.trim() } : {}),
          ...(instructions.trim() ? { instructions: instructions.trim() } : {}),
          ...(numOrUndef(speed) !== undefined ? { speed: numOrUndef(speed) } : {}),
        },
      });
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      audioRef.current = audio;
      audio.onended = () => URL.revokeObjectURL(url);
      audio.onerror = () => URL.revokeObjectURL(url);
      await audio.play();
    } catch (e) {
      report(e);
    } finally {
      setPreviewing(false);
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      const keywords = customKeywords
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean);
      await api.updateVoiceConfig({
        enabled,
        asr: {
          ...(asrProviderId ? { providerId: asrProviderId } : {}),
          ...(asrModelId ? { modelId: asrModelId } : {}),
          vadEnabled,
          silenceDurationMs: numOrUndef(silenceMs) ?? 500,
          threshold: numOrUndef(threshold) ?? 0.5,
          ...(asrMeta.supportsTranscriptMode || saved?.asr.transcriptMode ? { transcriptMode } : {}),
          ...(focusVoice.trim() ? { focusVoice: focusVoice.trim() } : {}),
          autoBotKeywords,
          ...(keywords.length > 0 ? { customKeywords: keywords } : {}),
        },
        tts: {
          ...(ttsProviderId ? { providerId: ttsProviderId } : {}),
          ...(ttsModelId ? { modelId: ttsModelId } : {}),
          voice: voice.trim() || "none",
          ...(voiceCaption.trim() ? { voiceCaption: voiceCaption.trim() } : {}),
          ...(instructions.trim() ? { instructions: instructions.trim() } : {}),
          speed: numOrUndef(speed) ?? 1,
        },
      });
      await refreshAll();
      toast("音声設定を保存しました", "success");
    } catch (e) {
      report(e);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <Card className="space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-medium">リアルタイム音声通話</h2>
            <p className="mt-0.5 text-xs text-zinc-500">
              ASR（認識・発話検出）と TTS（合成）をそれぞれプロバイダー・モデルごとに割り当てて使えます
            </p>
          </div>
          <Checkbox label="音声対話を有効にする" checked={enabled} onChange={setEnabled} />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-200 bg-zinc-50/70 px-3.5 py-2.5 text-xs dark:border-zinc-800 dark:bg-zinc-900/60">
          <span className="text-zinc-600 dark:text-zinc-300">
            speech.cpp サーバーの追加・編集や、chibi-tts の FT モデル（.gguf）アップロードは「プロバイダー」タブで行えます
          </span>
          <Button size="sm" variant="ghost" icon={<ExternalLink className="size-3.5" />} onClick={() => navigate("/settings/providers")}>
            プロバイダー設定を開く
          </Button>
        </div>

        {status && (
          <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3.5 text-sm dark:border-zinc-800 dark:bg-zinc-900/60">
            <div className="flex items-center gap-2 font-medium">
              {status.connected ? (
                <>
                  <CheckCircle2 className="size-4 text-emerald-600 dark:text-emerald-400" />
                  <span>通話準備 OK</span>
                </>
              ) : (
                <>
                  <XCircle className="size-4 text-red-600 dark:text-red-400" />
                  <span>未接続{status.error ? `（${status.error}）` : ""}</span>
                </>
              )}
            </div>
            <dl className="mt-2.5 grid grid-cols-[7.5rem_1fr] gap-y-1.5 text-xs">
              <dt className="text-zinc-500">音声認識（ASR）</dt>
              <dd className="flex flex-wrap items-center gap-1.5">
                {status.models?.asr ? (
                  <>
                    <span className="font-mono">{status.models.asr.name}</span>
                    {status.asrProviderId && <Badge>{status.asrProviderId}</Badge>}
                    {status.models.vad && <Badge tone="green">VAD: {status.models.vad.name}</Badge>}
                  </>
                ) : (
                  <Badge tone="amber">未読み込み</Badge>
                )}
              </dd>
              <dt className="text-zinc-500">音声合成（TTS）</dt>
              <dd className="flex flex-wrap items-center gap-1.5">
                {status.models?.tts ? (
                  <>
                    <span className="font-mono">{status.models.tts.name}</span>
                    {status.ttsProviderId && <Badge>{status.ttsProviderId}</Badge>}
                    {status.models.tts.sampleRate && <Badge>{status.models.tts.sampleRate / 1000} kHz</Badge>}
                  </>
                ) : (
                  <Badge tone="amber">未読み込み</Badge>
                )}
              </dd>
            </dl>
          </div>
        )}
      </Card>

      <Card className="space-y-4 p-5">
        <div>
          <h2 className="font-medium">既定の声（音声合成・TTS）</h2>
          <p className="mt-0.5 text-xs text-zinc-500">
            内蔵 chibi-tts（公式 / FT モデル）や speech.cpp を選べます。Bot ごとに別モデルを上書きすることも可能です
          </p>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="TTS プロバイダー">
            <Select
              value={ttsProviderId}
              onChange={(e) => {
                const nextPid = e.target.value;
                setTtsProviderId(nextPid);
                const nextModels = modelsForTask(status?.availableModels, "tts", nextPid || undefined);
                const first = nextModels[0];
                setTtsModelId(first?.modelId ?? "");
                setVoice(first?.voices?.[0] ?? "none");
              }}
            >
              {ttsProviders.map((p) => (
                <option key={p.provider.id} value={p.provider.id}>
                  {p.provider.name} ({p.provider.kind})
                </option>
              ))}
            </Select>
          </Field>
          <Field label="TTS モデル">
            <Select
              value={ttsModelId}
              onChange={(e) => {
                const nextMid = e.target.value;
                setTtsModelId(nextMid);
                const found = ttsModels.find((m) => m.modelId === nextMid);
                if (found?.voices?.length) setVoice(found.voices[0]!);
              }}
            >
              <option value="">プロバイダー既定</option>
              {ttsModels.map((m) => (
                <option key={m.id} value={m.modelId}>
                  {m.name}{m.source === "uploaded" || m.source === "url" || m.source === "local" ? " [FT]" : ""}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="声（voice）">
            <Select value={voice} onChange={(e) => setVoice(e.target.value)}>
              {ttsMeta.voices.map((v) => (
                <option key={v} value={v}>
                  {v === "none" ? "none（モデル既定／キャプション指定）" : v}
                </option>
              ))}
            </Select>
          </Field>
          {(ttsMeta.supportsSpeed || speed !== "1") && (
            <Field label="話す速さ（speed）" hint="1.0 が標準（0.5〜2.0）">
              <Input inputMode="decimal" value={speed} onChange={(e) => setSpeed(e.target.value)} placeholder="1.0" />
            </Field>
          )}
        </div>

        {(ttsMeta.supportsVoiceCaption || voiceCaption.trim().length > 0) && (
          <Field
            label="声質の説明（voice_caption・任意）"
            hint="Irodori-TTS v5 などで声の雰囲気を文章で指定できます"
          >
            <Input
              value={voiceCaption}
              onChange={(e) => setVoiceCaption(e.target.value)}
              placeholder="落ち着いた聞き取りやすい女性の声"
            />
          </Field>
        )}

        {(ttsMeta.supportsInstructions || instructions.trim().length > 0) && (
          <Field label="話し方の指示（instructions・任意）">
            <Input
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              placeholder="自然で親しみやすい会話調で"
            />
          </Field>
        )}

        <div className="flex flex-col gap-2 pt-1 sm:flex-row sm:items-end">
          <Field label="試聴テキスト" className="flex-1">
            <Input value={previewText} onChange={(e) => setPreviewText(e.target.value)} />
          </Field>
          <Button icon={<Volume2 className="size-4" />} loading={previewing} onClick={() => void playPreview()}>
            試しに聴く
          </Button>
        </div>
      </Card>

      <Card className="space-y-4 p-5">
        <div>
          <h2 className="font-medium">聞き取りと割り込み（音声認識・ASR / VAD）</h2>
          <p className="mt-0.5 text-xs text-zinc-500">
            VAD（発話区間検出）は ASR プロバイダー内蔵のもの（speech.cpp の silero-vad 等）を一体で使います
          </p>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="ASR プロバイダー">
            <Select
              value={asrProviderId}
              onChange={(e) => {
                const nextPid = e.target.value;
                setAsrProviderId(nextPid);
                const nextModels = modelsForTask(status?.availableModels, "asr", nextPid || undefined);
                setAsrModelId(nextModels[0]?.modelId ?? "");
              }}
            >
              {asrProviders.map((p) => (
                <option key={p.provider.id} value={p.provider.id}>
                  {p.provider.name} ({p.provider.kind})
                </option>
              ))}
            </Select>
          </Field>
          <Field label="ASR モデル">
            <Select value={asrModelId} onChange={(e) => setAsrModelId(e.target.value)}>
              <option value="">プロバイダー既定</option>
              {asrModels.map((m) => (
                <option key={m.id} value={m.modelId}>
                  {m.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <Checkbox label="サーバー側 VAD（発話の自動区切り・割り込み）を使う" checked={vadEnabled} onChange={setVadEnabled} />
          {asrMeta.vadModel ? (
            <Badge tone="green">VAD: {asrMeta.vadModel.name}</Badge>
          ) : (
            <Badge tone="amber">VAD 未検出（silero-vad 推奨）</Badge>
          )}
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="発話終了とみなす無音時間（ms）" hint="既定 500">
            <Input inputMode="numeric" value={silenceMs} onChange={(e) => setSilenceMs(e.target.value)} placeholder="500" />
          </Field>
          <Field label="発話検出のしきい値（0.1〜0.9）" hint="既定 0.5">
            <Input inputMode="decimal" value={threshold} onChange={(e) => setThreshold(e.target.value)} placeholder="0.5" />
          </Field>
        </div>

        {(asrMeta.supportsTranscriptMode || saved?.asr.transcriptMode) && (
          <Field label="書き起こしモード（Haas v1.5）">
            <Select
              value={transcriptMode}
              onChange={(e) => setTranscriptMode(e.target.value as "verbatim" | "intended")}
              className="max-w-md"
            >
              <option value="verbatim">そのまま書き起こす（verbatim・最速）</option>
              <option value="intended">フィラー・言い直しを整える（intended）</option>
            </Select>
          </Field>
        )}

        {(asrMeta.supportsFocusVoice || focusVoice.trim().length > 0) && (
          <Field label="注目する声紋（Focus mode・任意）" hint="speech.cpp に --add-voice で登録した名前">
            <Input value={focusVoice} onChange={(e) => setFocusVoice(e.target.value)} placeholder="未指定" className="max-w-sm" />
          </Field>
        )}

        {(asrMeta.supportsKeywords || customKeywords.trim().length > 0) && (
          <div className="space-y-3">
            <div>
              <Checkbox
                label="登録済みの Bot 名を自動でカスタム語彙に含める"
                checked={autoBotKeywords}
                onChange={setAutoBotKeywords}
              />
              {autoBotKeywords && botNames.length > 0 && (
                <p className="mt-1 text-xs text-zinc-500">対象: {botNames.join("、")}</p>
              )}
            </div>
            <Field
              label="追加のカスタム語彙（1 行に 1 語・任意）"
              hint="Haas では「Karakuri=カラクリ」のように読みも添えられます"
            >
              <Textarea
                rows={3}
                value={customKeywords}
                onChange={(e) => setCustomKeywords(e.target.value)}
                placeholder={"Karakuri=カラクリ\noMLX=オーエムエルエックス"}
              />
            </Field>
          </div>
        )}
      </Card>

      <div className="flex justify-end">
        <Button variant="primary" loading={saving} onClick={() => void save()}>
          保存
        </Button>
      </div>
    </div>
  );
}
