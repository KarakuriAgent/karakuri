import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Download, Plus, RefreshCw, Trash2, Upload, Volume2, XCircle } from "lucide-react";
import {
  formatVoiceBytes,
  modelsForTask,
  providersForTask,
  resolveAsrSelectionMeta,
  resolveTtsSelectionMeta,
} from "@karakuri/client";
import { api, type VoiceProviderStatus, type VoiceStatus } from "../lib/api";
import { useApp } from "../lib/store";
import { Badge, Button, Card, Checkbox, Field, Input, numOrUndef, Select, Textarea } from "../components/ui";

const DEFAULT_BASE_URL = "http://127.0.0.1:8080";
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

  // プロバイダー追加フォーム
  const [newProvId, setNewProvId] = useState("");
  const [newProvName, setNewProvName] = useState("");
  const [newProvUrl, setNewProvUrl] = useState(DEFAULT_BASE_URL);
  const [addingProvider, setAddingProvider] = useState(false);
  const [probingId, setProbingId] = useState<string | null>(null);

  // chibi FT モデルアップロード / URL 取り込み
  const [uploadName, setUploadName] = useState("");
  const [uploadId, setUploadId] = useState("");
  const [uploadVoices, setUploadVoices] = useState("");
  const [uploading, setUploading] = useState(false);
  const [importUrl, setImportUrl] = useState("");
  const [importName, setImportName] = useState("");
  const [importId, setImportId] = useState("");
  const [importing, setImporting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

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
  const chibiProvider = providers.find((p) => p.provider.kind === "chibi");
  const botNames = bots.map((b) => b.name).filter(Boolean);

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
    if (!confirm(`音声プロバイダー「${p.provider.name}」を削除しますか？`)) return;
    try {
      await api.deleteVoiceProvider(p.provider.id, true);
      await refreshAll();
      toast(`「${p.provider.name}」を削除しました`, "success");
    } catch (e) {
      report(e);
    }
  };

  const uploadGguf = async (providerId: string, file: File) => {
    setUploading(true);
    try {
      const voicesList = uploadVoices
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const created = await api.uploadVoiceModel(providerId, {
        file,
        filename: file.name,
        ...(uploadId.trim() ? { id: uploadId.trim() } : {}),
        name: uploadName.trim() || file.name.replace(/\.gguf$/i, ""),
        task: "tts",
        ...(voicesList.length > 0 ? { voices: voicesList } : {}),
      });
      setUploadName("");
      setUploadId("");
      setUploadVoices("");
      if (fileInputRef.current) fileInputRef.current.value = "";
      await refreshAll();
      toast(`FT モデル「${created.name}」を登録しました（話者: ${created.voices?.join(", ") || "既定"}）`, "success");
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
    if (!confirm(`カスタムモデル「${label}」を削除しますか？\nアップロードされた .gguf ファイルも消去されます。`)) return;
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
              ASR（認識・発話検出）と TTS（合成）を別々の音声プロバイダーに割り当てて使えます
            </p>
          </div>
          <Checkbox label="音声対話を有効にする" checked={enabled} onChange={setEnabled} />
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

      <Card className="space-y-4 p-5">
        <div>
          <h2 className="font-medium">音声プロバイダー管理</h2>
          <p className="mt-0.5 text-xs text-zinc-500">
            speech.cpp サーバーの追加や、内蔵 chibi-tts への FT モデル（.gguf）アップロードができます
          </p>
        </div>

        <div className="space-y-3">
          {providers.map((ps) => {
            const p = ps.provider;
            const customModels = ps.models.filter((m) => m.source !== "builtin" && m.source !== "remote");
            return (
              <div
                key={p.id}
                className="space-y-3 rounded-xl border border-zinc-200 p-3.5 dark:border-zinc-800"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-sm">{p.name}</span>
                    <Badge>{p.kind}</Badge>
                    {ps.connected ? (
                      <Badge tone="green">接続中 ({ps.models.length} モデル)</Badge>
                    ) : (
                      <Badge tone="amber">未接続</Badge>
                    )}
                    {p.kind === "speech.cpp" && <span className="font-mono text-xs text-zinc-500">{p.baseUrl}</span>}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="sm"
                      icon={<RefreshCw className="size-3.5" />}
                      loading={probingId === p.id}
                      onClick={() => void probeOne(p.id)}
                    >
                      再確認
                    </Button>
                    {p.kind === "speech.cpp" && providers.length > 1 && (
                      <Button
                        size="sm"
                        icon={<Trash2 className="size-3.5" />}
                        onClick={() => void removeProvider(ps)}
                      >
                        削除
                      </Button>
                    )}
                  </div>
                </div>
                {ps.error && <p className="text-xs text-amber-600 dark:text-amber-400">{ps.error}</p>}

                {p.kind === "chibi" && (
                  <div className="space-y-3 border-t border-zinc-200 pt-3 dark:border-zinc-800">
                    <div className="flex items-center justify-between">
                      <p className="text-xs font-medium text-zinc-600 dark:text-zinc-300">
                        FT / カスタムモデル（.gguf）
                      </p>
                      <span className="text-xs text-zinc-500">{customModels.length} 件</span>
                    </div>
                    {customModels.length > 0 && (
                      <div className="space-y-1.5">
                        {customModels.map((m) => (
                          <div
                            key={m.id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-zinc-50 px-3 py-2 text-xs dark:bg-zinc-900"
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-medium">{m.name}</span>
                              <span className="font-mono text-zinc-500">{m.modelId}</span>
                              {m.voices?.length ? <Badge>{m.voices.join(", ")}</Badge> : null}
                              {m.fileSizeBytes ? <span className="text-zinc-500">{formatVoiceBytes(m.fileSizeBytes)}</span> : null}
                            </div>
                            <Button
                              size="sm"
                              icon={<Trash2 className="size-3.5" />}
                              onClick={() => void deleteCustomModel(p.id, m.modelId, m.name)}
                            >
                              削除
                            </Button>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="grid gap-2 sm:grid-cols-3">
                      <Input
                        value={uploadName}
                        onChange={(e) => setUploadName(e.target.value)}
                        placeholder="表示名（省略時はファイル名）"
                      />
                      <Input
                        value={uploadId}
                        onChange={(e) => setUploadId(e.target.value)}
                        placeholder="モデル ID（任意・英小文字）"
                        className="font-mono"
                      />
                      <Input
                        value={uploadVoices}
                        onChange={(e) => setUploadVoices(e.target.value)}
                        placeholder="話者名（省略時は自動検出）"
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept=".gguf"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) void uploadGguf(p.id, file);
                        }}
                      />
                      <Button
                        size="sm"
                        icon={<Upload className="size-3.5" />}
                        loading={uploading}
                        onClick={() => fileInputRef.current?.click()}
                      >
                        .gguf ファイルをアップロード
                      </Button>
                    </div>

                    <div className="grid gap-2 pt-1 sm:grid-cols-[1fr_10rem_8rem_auto]">
                      <Input
                        value={importUrl}
                        onChange={(e) => setImportUrl(e.target.value)}
                        placeholder="https://.../.gguf（URL から取り込み）"
                        className="font-mono"
                      />
                      <Input
                        value={importName}
                        onChange={(e) => setImportName(e.target.value)}
                        placeholder="モデル名（必須）"
                      />
                      <Input
                        value={importId}
                        onChange={(e) => setImportId(e.target.value)}
                        placeholder="ID（任意）"
                        className="font-mono"
                      />
                      <Button
                        size="sm"
                        icon={<Download className="size-3.5" />}
                        loading={importing}
                        disabled={!importUrl.trim() || !importName.trim()}
                        onClick={() => void importGgufFromUrl(p.id)}
                      >
                        URL 取得
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="space-y-2 border-t border-zinc-200 pt-3 dark:border-zinc-800">
          <p className="text-xs font-medium text-zinc-600 dark:text-zinc-300">speech.cpp サーバーを追加</p>
          <div className="grid gap-2 sm:grid-cols-[8rem_10rem_1fr_auto]">
            <Input
              value={newProvId}
              onChange={(e) => setNewProvId(e.target.value)}
              placeholder="ID（任意）"
              className="font-mono"
            />
            <Input
              value={newProvName}
              onChange={(e) => setNewProvName(e.target.value)}
              placeholder="表示名"
            />
            <Input
              value={newProvUrl}
              onChange={(e) => setNewProvUrl(e.target.value)}
              placeholder={DEFAULT_BASE_URL}
              className="font-mono"
            />
            <Button
              size="sm"
              icon={<Plus className="size-3.5" />}
              loading={addingProvider}
              disabled={!newProvUrl.trim()}
              onClick={() => void addSpeechProvider()}
            >
              追加
            </Button>
          </div>
          {!chibiProvider && (
            <Button
              size="sm"
              icon={<Plus className="size-3.5" />}
              onClick={async () => {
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
        </div>
      </Card>

      <div className="flex justify-end">
        <Button variant="primary" loading={saving} onClick={() => void save()}>
          保存
        </Button>
      </div>
    </div>
  );
}
