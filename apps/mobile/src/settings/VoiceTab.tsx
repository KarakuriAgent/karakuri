// Web の settings/VoiceTab.tsx を移したもの
import { useEffect, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { CheckCircle2, ExternalLink, Volume2, XCircle } from "lucide-react-native";
import {
  modelsForTask,
  providersForTask,
  resolveAsrSelectionMeta,
  resolveTtsSelectionMeta,
  type VoiceProviderStatus,
  type VoiceStatus,
} from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { Badge, Button, Card, Checkbox, Field, H2, Hint, Input, mono, numOrUndef, Select, Textarea, Txt } from "../ui/kit";
import { useTheme } from "../ui/theme";
import { playAudio, stopAudio } from "../platform/audio";
import { useOpenSettings } from "./nav";

const PREVIEW_DEFAULT_TEXT = "こんにちは、音声通話の準備ができました。";

function Row({ label, children }: { label: string; children: ReactNode }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start" }}>
      <Text style={{ width: 120, fontSize: 12, lineHeight: 16, color: t.subtle }}>{label}</Text>
      <View style={{ flex: 1, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>{children}</View>
    </View>
  );
}

export function VoiceTab() {
  const { api } = useClient();
  const { settings, voiceStatus, bots, reloadConfig, reloadVoiceStatus, toast, report } = useApp();
  const openSettings = useOpenSettings();
  const t = useTheme();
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

  useEffect(() => {
    if (voiceStatus) {
      setStatus(voiceStatus);
      if (!asrProviderId && voiceStatus.asrProviderId) setAsrProviderId(voiceStatus.asrProviderId);
      if (!ttsProviderId && voiceStatus.ttsProviderId) setTtsProviderId(voiceStatus.ttsProviderId);
    }
  }, [voiceStatus, asrProviderId, ttsProviderId]);

  useEffect(() => stopAudio, []);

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
  const monoText = { fontFamily: mono, fontSize: 12, lineHeight: 16, color: t.text };

  const playPreview = async () => {
    setPreviewing(true);
    try {
      stopAudio();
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
      await playAudio(blob);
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
    <View style={{ gap: 24 }}>
      <Card>
        <View style={{ gap: 12 }}>
          <View style={{ gap: 2 }}>
            <H2>リアルタイム音声通話</H2>
            <Hint small>ASR（認識・発話検出）と TTS（合成）をそれぞれプロバイダー・モデルごとに割り当てて使えます</Hint>
          </View>
          <Checkbox label="音声対話を有効にする" checked={enabled} onChange={setEnabled} />
        </View>

        <View style={{ borderWidth: 1, borderColor: t.cardBorder, backgroundColor: t.side, borderRadius: 12, padding: 12, gap: 8 }}>
          <Hint small>speech.cpp サーバーの追加・編集や、chibi-tts の FT モデル（.gguf）アップロードは「プロバイダー」タブで行えます</Hint>
          <Button
            size="sm"
            variant="ghost"
            style={{ alignSelf: "flex-start" }}
            icon={ExternalLink}
            onPress={() => openSettings("/settings/providers")}
          >
            プロバイダー設定を開く
          </Button>
        </View>

        {status && (
          <View style={{ borderWidth: 1, borderColor: t.cardBorder, backgroundColor: t.side, borderRadius: 12, padding: 14, gap: 10 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              {status.connected ? (
                <>
                  <CheckCircle2 size={16} color={t.success} />
                  <Txt style={{ fontWeight: "500" }}>通話準備 OK</Txt>
                </>
              ) : (
                <>
                  <XCircle size={16} color={t.danger} />
                  <Txt style={{ flex: 1, fontWeight: "500" }}>未接続{status.error ? `（${status.error}）` : ""}</Txt>
                </>
              )}
            </View>
            <View style={{ gap: 6 }}>
              <Row label="音声認識（ASR）">
                {status.models?.asr ? (
                  <>
                    <Text style={monoText}>{status.models.asr.name}</Text>
                    {status.asrProviderId && <Badge>{status.asrProviderId}</Badge>}
                    {status.models.vad && <Badge tone="green">VAD: {status.models.vad.name}</Badge>}
                  </>
                ) : (
                  <Badge tone="amber">未読み込み</Badge>
                )}
              </Row>
              <Row label="音声合成（TTS）">
                {status.models?.tts ? (
                  <>
                    <Text style={monoText}>{status.models.tts.name}</Text>
                    {status.ttsProviderId && <Badge>{status.ttsProviderId}</Badge>}
                    {status.models.tts.sampleRate && <Badge>{status.models.tts.sampleRate / 1000} kHz</Badge>}
                  </>
                ) : (
                  <Badge tone="amber">未読み込み</Badge>
                )}
              </Row>
            </View>
          </View>
        )}
      </Card>

      <Card>
        <View style={{ gap: 2 }}>
          <H2>既定の声（音声合成・TTS）</H2>
          <Hint small>内蔵 chibi-tts（公式 / FT モデル）や speech.cpp を選べます</Hint>
        </View>

        <View style={{ gap: 12 }}>
          <Field label="TTS プロバイダー">
            <Select
              title="TTS プロバイダー"
              value={ttsProviderId}
              options={ttsProviders.map((p) => ({ value: p.provider.id, label: `${p.provider.name} (${p.provider.kind})` }))}
              onChange={(nextPid) => {
                setTtsProviderId(nextPid);
                const nextModels = modelsForTask(status?.availableModels, "tts", nextPid || undefined);
                const first = nextModels[0];
                setTtsModelId(first?.modelId ?? "");
                setVoice(first?.voices?.[0] ?? "none");
              }}
            />
          </Field>
          <Field label="TTS モデル">
            <Select
              title="TTS モデル"
              value={ttsModelId}
              options={[
                { value: "", label: "プロバイダー既定" },
                ...ttsModels.map((m) => ({
                  value: m.modelId,
                  label: `${m.name}${m.source === "uploaded" || m.source === "url" || m.source === "local" ? " [FT]" : ""}`,
                })),
              ]}
              onChange={(nextMid) => {
                setTtsModelId(nextMid);
                const found = ttsModels.find((m) => m.modelId === nextMid);
                if (found?.voices?.length) setVoice(found.voices[0]!);
              }}
            />
          </Field>
          <Field label="声（voice）">
            <Select
              title="声（voice）"
              value={voice}
              options={ttsMeta.voices.map((v) => ({ value: v, label: v === "none" ? "none（モデル既定／キャプション指定）" : v }))}
              onChange={setVoice}
            />
          </Field>
          {(ttsMeta.supportsSpeed || speed !== "1") && (
            <Field label="話す速さ（speed）" hint="1.0 が標準（0.5〜2.0）">
              <Input keyboardType="decimal-pad" value={speed} onChangeText={setSpeed} placeholder="1.0" />
            </Field>
          )}
        </View>

        {(ttsMeta.supportsVoiceCaption || voiceCaption.trim().length > 0) && (
          <Field label="声質の説明（voice_caption・任意）">
            <Input value={voiceCaption} onChangeText={setVoiceCaption} placeholder="落ち着いた聞き取りやすい女性の声" />
          </Field>
        )}

        {(ttsMeta.supportsInstructions || instructions.trim().length > 0) && (
          <Field label="話し方の指示（instructions・任意）">
            <Input value={instructions} onChangeText={setInstructions} placeholder="自然で親しみやすい会話調で" />
          </Field>
        )}

        <View style={{ gap: 8, paddingTop: 4 }}>
          <Field label="試聴テキスト">
            <Input value={previewText} onChangeText={setPreviewText} />
          </Field>
          <Button style={{ alignSelf: "flex-start" }} icon={Volume2} loading={previewing} onPress={() => void playPreview()}>
            試しに聴く
          </Button>
        </View>
      </Card>

      <Card>
        <View style={{ gap: 2 }}>
          <H2>聞き取りと割り込み（音声認識・ASR / VAD）</H2>
          <Hint small>VAD（発話区間検出）は ASR プロバイダー内蔵のもの（speech.cpp の silero-vad 等）を一体で使います</Hint>
        </View>

        <View style={{ gap: 12 }}>
          <Field label="ASR プロバイダー">
            <Select
              title="ASR プロバイダー"
              value={asrProviderId}
              options={asrProviders.map((p) => ({ value: p.provider.id, label: `${p.provider.name} (${p.provider.kind})` }))}
              onChange={(nextPid) => {
                setAsrProviderId(nextPid);
                const nextModels = modelsForTask(status?.availableModels, "asr", nextPid || undefined);
                setAsrModelId(nextModels[0]?.modelId ?? "");
              }}
            />
          </Field>
          <Field label="ASR モデル">
            <Select
              title="ASR モデル"
              value={asrModelId}
              options={[
                { value: "", label: "プロバイダー既定" },
                ...asrModels.map((m) => ({ value: m.modelId, label: m.name })),
              ]}
              onChange={setAsrModelId}
            />
          </Field>
          <Checkbox label="サーバー側 VAD（発話の自動区切り・割り込み）を使う" checked={vadEnabled} onChange={setVadEnabled} />
          <Field label="発話終了とみなす無音時間（ms）" hint="既定 500">
            <Input keyboardType="number-pad" value={silenceMs} onChangeText={setSilenceMs} placeholder="500" />
          </Field>
          <Field label="発話検出のしきい値（0.1〜0.9）" hint="既定 0.5">
            <Input keyboardType="decimal-pad" value={threshold} onChangeText={setThreshold} placeholder="0.5" />
          </Field>
        </View>

        {(asrMeta.supportsTranscriptMode || saved?.asr.transcriptMode) && (
          <Field label="書き起こしモード（Haas v1.5）">
            <Select<"verbatim" | "intended">
              title="書き起こしモード"
              value={transcriptMode}
              options={[
                { value: "verbatim", label: "そのまま書き起こす（verbatim・最速）" },
                { value: "intended", label: "フィラー・言い直しを整える（intended）" },
              ]}
              onChange={setTranscriptMode}
            />
          </Field>
        )}

        {(asrMeta.supportsFocusVoice || focusVoice.trim().length > 0) && (
          <Field label="注目する声紋（Focus mode・任意）">
            <Input value={focusVoice} onChangeText={setFocusVoice} placeholder="未指定" autoCapitalize="none" autoCorrect={false} />
          </Field>
        )}

        {(asrMeta.supportsKeywords || customKeywords.trim().length > 0) && (
          <View style={{ gap: 12 }}>
            <View>
              <Checkbox label="登録済みの Bot 名を自動でカスタム語彙に含める" checked={autoBotKeywords} onChange={setAutoBotKeywords} />
              {autoBotKeywords && botNames.length > 0 && <Hint small style={{ marginTop: 4 }}>対象: {botNames.join("、")}</Hint>}
            </View>
            <Field label="追加のカスタム語彙（1 行に 1 語・任意）">
              <Textarea
                rows={3}
                value={customKeywords}
                onChangeText={setCustomKeywords}
                placeholder={"Karakuri=カラクリ\noMLX=オーエムエルエックス"}
                autoCapitalize="none"
                autoCorrect={false}
              />
            </Field>
          </View>
        )}
      </Card>

      <View style={{ alignItems: "flex-end" }}>
        <Button variant="primary" loading={saving} onPress={() => void save()}>
          保存
        </Button>
      </View>
    </View>
  );
}
