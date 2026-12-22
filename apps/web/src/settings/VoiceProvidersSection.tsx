import { useRef, useState } from "react";
import { Download, Mic, Pencil, Plus, RefreshCw, Trash2, Upload } from "lucide-react";
import { deleteUnlessUsed, formatVoiceBytes } from "@karakuri/client";
import { api, type VoiceProviderConfig, type VoiceProviderStatus } from "../lib/api";
import { useApp } from "../lib/store";
import { Badge, Button, Card, Field, Input, Modal, Select } from "../components/ui";

const DEFAULT_BASE_URL = "http://127.0.0.1:8080";

export function VoiceProvidersSection() {
  const { voiceStatus, reloadConfig, reloadVoiceStatus, toast, report } = useApp();
  const providers: VoiceProviderStatus[] = voiceStatus?.providers ?? [];
  const hasChibi = providers.some((p) => p.provider.kind === "chibi");

  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<VoiceProviderConfig | null>(null);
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

  const refreshAll = async () => {
    await Promise.all([reloadConfig(), reloadVoiceStatus()]);
  };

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

  const removeProvider = async (ps: VoiceProviderStatus) => {
    if (!confirm(`音声プロバイダー「${ps.provider.name}」を削除しますか？`)) return;
    try {
      if (!(await deleteUnlessUsed((force) => api.deleteVoiceProvider(ps.provider.id, force), confirm))) return;
      await refreshAll();
      toast(`「${ps.provider.name}」を削除しました`, "success");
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
      if (!(await deleteUnlessUsed((force) => api.deleteVoiceModel(providerId, modelId, force), confirm))) return;
      await refreshAll();
      toast(`「${label}」を削除しました`, "success");
    } catch (e) {
      report(e);
    }
  };

  return (
    <div className="space-y-4 border-t border-zinc-200 pt-6 dark:border-zinc-800">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 font-medium">
            <Mic className="size-4 text-zinc-500" />
            音声プロバイダー
          </h2>
          <p className="mt-0.5 text-xs text-zinc-500">
            speech.cpp や内蔵 chibi-tts（FT 済み .gguf アップロード）を登録します。使う ASR / TTS の割り当ては「音声」タブで行います
          </p>
        </div>
        <Button icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
          音声プロバイダーを追加
        </Button>
      </div>

      {providers.map((ps) => {
        const p = ps.provider;
        const customModels = ps.models.filter((m) => m.source !== "builtin" && m.source !== "remote");
        const asrCount = ps.models.filter((m) => m.task === "asr").length;
        const vadCount = ps.models.filter((m) => m.task === "vad").length;
        const ttsCount = ps.models.filter((m) => m.task === "tts").length;
        return (
          <Card key={p.id} className="space-y-3 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{p.name}</span>
                  <span className="font-mono text-xs text-zinc-400">{p.id}</span>
                  <Badge>{p.kind}</Badge>
                  {p.autoSeeded && <Badge tone="amber">自動登録</Badge>}
                  {ps.connected ? (
                    <Badge tone="green">接続中</Badge>
                  ) : (
                    <Badge tone="amber">未接続</Badge>
                  )}
                </div>
                {p.kind === "speech.cpp" ? (
                  <div className="mt-1 truncate font-mono text-xs text-zinc-500">{p.baseUrl}</div>
                ) : (
                  <div className="mt-1 text-xs text-zinc-500">
                    内蔵 WASM ランタイム · 既定量子化: {p.defaultQuant ?? "int8"}
                  </div>
                )}
                <div className="mt-1 text-xs text-zinc-500">
                  TTS {ttsCount} 件 · ASR {asrCount} 件 · VAD {vadCount} 件
                </div>
                {ps.error && <div className="mt-1 text-xs text-amber-600 dark:text-amber-400">{ps.error}</div>}
              </div>
              <div className="flex flex-wrap gap-1">
                <Button
                  size="sm"
                  icon={<RefreshCw className="size-3.5" />}
                  loading={probingId === p.id}
                  onClick={() => void probeOne(p.id)}
                >
                  接続・モデル確認
                </Button>
                <Button size="sm" variant="ghost" icon={<Pencil className="size-3.5" />} onClick={() => setEditing(p)} aria-label="編集" />
                {providers.length > 1 && (
                  <Button
                    size="sm"
                    variant="danger"
                    icon={<Trash2 className="size-3.5" />}
                    aria-label="削除"
                    onClick={() => void removeProvider(ps)}
                  />
                )}
              </div>
            </div>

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
                      // 失敗した後に、同じファイルをもう一度選べるようにする
                      e.target.value = "";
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
          </Card>
        );
      })}

      {adding && <VoiceProviderModal hasChibi={hasChibi} onClose={() => setAdding(false)} />}
      {editing && <VoiceProviderModal initial={editing} hasChibi={hasChibi} onClose={() => setEditing(null)} />}
    </div>
  );
}

function VoiceProviderModal({
  initial,
  hasChibi,
  onClose,
}: {
  initial?: VoiceProviderConfig;
  hasChibi: boolean;
  onClose(): void;
}) {
  const { reloadConfig, reloadVoiceStatus, toast, report } = useApp();
  const [kind, setKind] = useState<"speech.cpp" | "chibi">(initial?.kind ?? "speech.cpp");
  const [id, setId] = useState(initial?.id ?? "");
  const [name, setName] = useState(initial?.name ?? "");
  const [baseUrl, setBaseUrl] = useState(initial?.kind === "speech.cpp" ? initial.baseUrl : DEFAULT_BASE_URL);
  const [defaultQuant, setDefaultQuant] = useState<"int8" | "int4">(
    initial?.kind === "chibi" ? (initial.defaultQuant ?? "int8") : "int8",
  );
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    try {
      if (initial) {
        await api.updateVoiceProvider(initial.id, {
          name: name.trim() || initial.id,
          ...(initial.kind === "speech.cpp" ? { baseUrl: baseUrl.trim() || DEFAULT_BASE_URL } : { defaultQuant }),
        });
      } else {
        const provId = id.trim() || (kind === "chibi" ? "chibi" : `speech-${Date.now().toString(36).slice(-4)}`);
        const provName = name.trim() || (kind === "chibi" ? "chibi (内蔵)" : provId);
        if (kind === "speech.cpp") {
          await api.createVoiceProvider({ id: provId, name: provName, kind: "speech.cpp", baseUrl: baseUrl.trim() || DEFAULT_BASE_URL });
        } else {
          await api.createVoiceProvider({ id: provId, name: provName, kind: "chibi", defaultQuant });
        }
      }
      await Promise.all([reloadConfig(), reloadVoiceStatus()]);
      toast(initial ? "音声プロバイダーを更新しました" : "音声プロバイダーを追加しました", "success");
      onClose();
    } catch (e) {
      report(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={initial ? `音声プロバイダー「${initial.id}」を編集` : "音声プロバイダーを追加"}
      footer={
        <>
          <Button onClick={onClose}>キャンセル</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={kind === "speech.cpp" && !baseUrl.trim()}
            onClick={() => void submit()}
          >
            {initial ? "保存" : "追加"}
          </Button>
        </>
      }
    >
      {!initial && (
        <Field label="種類">
          <Select value={kind} onChange={(e) => setKind(e.target.value as "speech.cpp" | "chibi")}>
            <option value="speech.cpp">speech.cpp（外部サーバー）</option>
            <option value="chibi" disabled={hasChibi}>
              chibi（内蔵 WASM ランタイム）{hasChibi ? " — 登録済み" : ""}
            </option>
          </Select>
        </Field>
      )}
      {!initial && (
        <Field label="ID（任意）" hint="小文字英数字と - _ .">
          <Input value={id} onChange={(e) => setId(e.target.value)} placeholder={kind === "chibi" ? "chibi" : "speech-local"} className="font-mono" />
        </Field>
      )}
      <Field label="表示名">
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={kind === "chibi" ? "chibi (内蔵)" : "speech.cpp"} />
      </Field>
      {kind === "speech.cpp" ? (
        <Field label="サーバー URL">
          <Input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder={DEFAULT_BASE_URL} className="font-mono" />
        </Field>
      ) : (
        <Field label="既定の量子化" hint="サーバー実行では音質重視の int8 が既定です">
          <Select value={defaultQuant} onChange={(e) => setDefaultQuant(e.target.value as "int8" | "int4")}>
            <option value="int8">int8（約 5 MB・高音質）</option>
            <option value="int4">int4（約 3 MB・超軽量）</option>
          </Select>
        </Field>
      )}
    </Modal>
  );
}
