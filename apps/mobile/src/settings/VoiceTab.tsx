// Web の settings/VoiceTab.tsx を移したもの
import { useEffect, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import * as DocumentPicker from "expo-document-picker";
import { File as FsFile } from "expo-file-system";
import { CheckCircle2, Download, Plus, RefreshCw, Trash2, Upload, Volume2, XCircle } from "lucide-react-native";
import {
  formatVoiceBytes,
  modelsForTask,
  providersForTask,
  resolveAsrSelectionMeta,
  resolveTtsSelectionMeta,
  type VoiceProviderStatus,
  type VoiceStatus,
} from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { Badge, Button, Card, Checkbox, confirmAsk, Field, H2, Hint, Input, mono, numOrUndef, Select, Textarea, Txt } from "../ui/kit";
import { useTheme } from "../ui/theme";
import { playAudio, stopAudio } from "../platform/audio";

const DEFAULT_BASE_URL = "http://127.0.0.1:8080";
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

  const [newProvId, setNewProvId] = useState("");
  const [newProvName, setNewProvName] = useState("");
  const [newProvUrl, setNewProvUrl] = useState(DEFAULT_BASE_URL);
  const [addingProvider, setAddingProvider] = useState(false);
  const [probingId, setProbingId] = useState<string | null>(null);

  const [uploadName, setUploadName] = useState("");
  const [uploadId, setUploadId] = useState("");
  const [uploadVoices, setUploadVoices] = useState("");
  const [uploading, setUploading] = useState(false);
  const [importUrl, setImportUrl] = useState("");
  const [importName, setImportName] = useState("");
  const [importId, setImportId] = useState("");
  const [importing, setImporting] = useState(false);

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
  const chibiProvider = providers.find((p) => p.provider.kind === "chibi");
  const botNames = bots.map((b) => b.name).filter(Boolean);
  const monoText = { fontFamily: mono, fontSize: 12, lineHeight: 16, color: t.text };

  const probeOne = async (id: string) => {
    setProbingId(id);
    try {
      const res = await api.probeVoiceProvider(id);
      await refreshAll();
      if (res.connected) toast(`${res.provider.name}: ${res.models.length} 個のモデルを検出しました`, "success");
      else toast(res.error ?? `${res.provider.name} に接続できませんでした`, "error");
    } catch (e) {
      report(e);
    } finally {
      setProbingId(null);
    }
  };

  const addSpeechProvider = async () => {
    const cleanUrl = newProvUrl.trim();
    const id = newProvId.trim() || `speech-${Date.now().toString(36).slice(-4)}`;
    const name = newProvName.trim() || id;
    if (!cleanUrl) return;
    setAddingProvider(true);
    try {
      await api.createVoiceProvider({ id, name, kind: "speech.cpp", baseUrl: cleanUrl });
      setNewProvId("");
      setNewProvName("");
      await refreshAll();
      toast(`音声プロバイダー「${name}」を追加しました`, "success");
    } catch (e) {
      report(e);
    } finally {
      setAddingProvider(false);
    }
  };

  const removeProvider = async (p: VoiceProviderStatus) => {
    if (!(await confirmAsk(`音声プロバイダー「${p.provider.name}」を削除しますか？`, { ok: "削除", destructive: true }))) return;
    try {
      await api.deleteVoiceProvider(p.provider.id, true);
      await refreshAll();
      toast(`「${p.provider.name}」を削除しました`, "success");
    } catch (e) {
      report(e);
    }
  };

  const pickAndUploadGguf = async (providerId: string) => {
    const picked = await DocumentPicker.getDocumentAsync({ type: "*/*", copyToCacheDirectory: true });
    if (picked.canceled || !picked.assets?.[0]) return;
    const asset = picked.assets[0];
    setUploading(true);
    try {
      const voicesList = uploadVoices
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const created = await api.uploadVoiceModel(providerId, {
        file: new FsFile(asset.uri) as unknown as Blob,
        filename: asset.name,
        ...(uploadId.trim() ? { id: uploadId.trim() } : {}),
        name: uploadName.trim() || asset.name.replace(/\.gguf$/i, ""),
        task: "tts",
        ...(voicesList.length > 0 ? { voices: voicesList } : {}),
      });
      setUploadName("");
      setUploadId("");
      setUploadVoices("");
      await refreshAll();
      toast(`FT モデル「${created.name}」を登録しました`, "success");
    } catch (e) {
      report(e);
    } finally {
      setUploading(false);
    }
  };

  const importGgufFromUrl = async (providerId: string) => {
    if (!importUrl.trim() || !importName.trim()) return;
    setImporting(true);
    try {
      const created = await api.importVoiceModelFromUrl(providerId, {
        url: importUrl.trim(),
        name: importName.trim(),
        ...(importId.trim() ? { id: importId.trim() } : {}),
        task: "tts",
      });
      setImportUrl("");
      setImportName("");
      setImportId("");
      await refreshAll();
      toast(`URL から「${created.name}」を取り込みました`, "success");
    } catch (e) {
      report(e);
    } finally {
      setImporting(false);
    }
  };

  const deleteCustomModel = async (providerId: string, modelId: string, label: string) => {
    if (!(await confirmAsk(`カスタムモデル「${label}」を削除しますか？`, { ok: "削除", destructive: true }))) return;
    try {
      await api.deleteVoiceModel(providerId, modelId);
      await refreshAll();
      toast(`「${label}」を削除しました`, "success");
    } catch (e) {
      report(e);
    }
  };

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
            <Hint small>ASR（認識・発話検出）と TTS（合成）を別々の音声プロバイダーに割り当てて使えます</Hint>
          </View>
          <Checkbox label="音声対話を有効にする" checked={enabled} onChange={setEnabled} />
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

      <Card>
        <View style={{ gap: 2 }}>
          <H2>音声プロバイダー管理</H2>
          <Hint small>speech.cpp サーバーの追加や、内蔵 chibi-tts への FT モデル（.gguf）登録ができます</Hint>
        </View>

        <View style={{ gap: 12 }}>
          {providers.map((ps) => {
            const p = ps.provider;
            const customModels = ps.models.filter((m) => m.source !== "builtin" && m.source !== "remote");
            return (
              <View key={p.id} style={{ borderWidth: 1, borderColor: t.cardBorder, borderRadius: 12, padding: 12, gap: 10 }}>
                <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                    <Txt style={{ fontWeight: "600" }}>{p.name}</Txt>
                    <Badge>{p.kind}</Badge>
                    <Badge tone={ps.connected ? "green" : "amber"}>
                      {ps.connected ? `接続中 (${ps.models.length})` : "未接続"}
                    </Badge>
                  </View>
                  <View style={{ flexDirection: "row", gap: 6 }}>
                    <Button size="sm" icon={RefreshCw} loading={probingId === p.id} onPress={() => void probeOne(p.id)}>
                      再確認
                    </Button>
                    {p.kind === "speech.cpp" && providers.length > 1 && (
                      <Button size="sm" icon={Trash2} onPress={() => void removeProvider(ps)}>
                        削除
                      </Button>
                    )}
                  </View>
                </View>
                {p.kind === "speech.cpp" && <Text style={monoText}>{p.baseUrl}</Text>}
                {ps.error && <Hint small>{ps.error}</Hint>}

                {p.kind === "chibi" && (
                  <View style={{ gap: 10, borderTopWidth: 1, borderTopColor: t.cardBorder, paddingTop: 10 }}>
                    <Txt style={{ fontSize: 12, fontWeight: "600" }}>FT / カスタムモデル（.gguf） · {customModels.length} 件</Txt>
                    {customModels.map((m) => (
                      <View
                        key={m.id}
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          backgroundColor: t.side,
                          borderRadius: 8,
                          padding: 10,
                        }}
                      >
                        <View style={{ flex: 1, gap: 2 }}>
                          <Txt style={{ fontSize: 13, fontWeight: "500" }}>{m.name}</Txt>
                          <Hint small>
                            {m.modelId}
                            {m.voices?.length ? ` · ${m.voices.join(", ")}` : ""}
                            {m.fileSizeBytes ? ` · ${formatVoiceBytes(m.fileSizeBytes)}` : ""}
                          </Hint>
                        </View>
                        <Button size="sm" icon={Trash2} onPress={() => void deleteCustomModel(p.id, m.modelId, m.name)}>
                          削除
                        </Button>
                      </View>
                    ))}
                    <Input value={uploadName} onChangeText={setUploadName} placeholder="表示名（省略時はファイル名）" />
                    <Input value={uploadId} onChangeText={setUploadId} placeholder="モデル ID（任意・英小文字）" autoCapitalize="none" autoCorrect={false} />
                    <Input value={uploadVoices} onChangeText={setUploadVoices} placeholder="話者名（省略時は自動検出）" autoCapitalize="none" autoCorrect={false} />
                    <Button style={{ alignSelf: "flex-start" }} size="sm" icon={Upload} loading={uploading} onPress={() => void pickAndUploadGguf(p.id)}>
                      .gguf ファイルをアップロード
                    </Button>
                    <Input value={importUrl} onChangeText={setImportUrl} placeholder="https://.../.gguf（URL 取り込み）" autoCapitalize="none" autoCorrect={false} keyboardType="url" />
                    <Input value={importName} onChangeText={setImportName} placeholder="モデル名（必須）" />
                    <Input value={importId} onChangeText={setImportId} placeholder="ID（任意）" autoCapitalize="none" autoCorrect={false} />
                    <Button
                      style={{ alignSelf: "flex-start" }}
                      size="sm"
                      icon={Download}
                      loading={importing}
                      disabled={!importUrl.trim() || !importName.trim()}
                      onPress={() => void importGgufFromUrl(p.id)}
                    >
                      URL 取得
                    </Button>
                  </View>
                )}
              </View>
            );
          })}
        </View>

        <View style={{ gap: 8, borderTopWidth: 1, borderTopColor: t.cardBorder, paddingTop: 12 }}>
          <Txt style={{ fontSize: 12, fontWeight: "600" }}>speech.cpp サーバーを追加</Txt>
          <Input value={newProvId} onChangeText={setNewProvId} placeholder="ID（任意）" autoCapitalize="none" autoCorrect={false} />
          <Input value={newProvName} onChangeText={setNewProvName} placeholder="表示名" />
          <Input value={newProvUrl} onChangeText={setNewProvUrl} placeholder={DEFAULT_BASE_URL} autoCapitalize="none" autoCorrect={false} keyboardType="url" />
          <Button style={{ alignSelf: "flex-start" }} size="sm" icon={Plus} loading={addingProvider} disabled={!newProvUrl.trim()} onPress={() => void addSpeechProvider()}>
            追加
          </Button>
          {!chibiProvider && (
            <Button
              style={{ alignSelf: "flex-start" }}
              size="sm"
              icon={Plus}
              onPress={async () => {
                try {
                  await api.createVoiceProvider({ id: "chibi", name: "chibi (内蔵)", kind: "chibi", defaultQuant: "int8" });
                  await refreshAll();
                  toast("内蔵 chibi プロバイダーを追加しました", "success");
                } catch (e) {
                  report(e);
                }
              }}
            >
              内蔵 chibi プロバイダーを追加
            </Button>
          )}
        </View>
      </Card>

      <View style={{ alignItems: "flex-end" }}>
        <Button variant="primary" loading={saving} onPress={() => void save()}>
          保存
        </Button>
      </View>
    </View>
  );
}
