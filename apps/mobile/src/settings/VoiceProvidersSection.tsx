// Web の settings/VoiceProvidersSection.tsx を移したもの
import { useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import * as DocumentPicker from "expo-document-picker";
import { File as FsFile } from "expo-file-system";
import { Download, Mic, Pencil, Plus, RefreshCw, Trash2, Upload } from "lucide-react-native";
import { deleteUnlessUsed, formatVoiceBytes, type VoiceProviderConfig, type VoiceProviderStatus } from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { Badge, Button, Card, confirmAsk, Field, H2, Hint, Input, Modal, mono, Select, Txt } from "../ui/kit";
import { useTheme } from "../ui/theme";

const DEFAULT_BASE_URL = "http://127.0.0.1:8080";

function Footer({ children }: { children: ReactNode }) {
  return <View style={{ flex: 1, flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", alignItems: "center", gap: 8 }}>{children}</View>;
}

export function VoiceProvidersSection() {
  const { api } = useClient();
  const { voiceStatus, reloadConfig, reloadVoiceStatus, toast, report } = useApp();
  const t = useTheme();
  const providers: VoiceProviderStatus[] = voiceStatus?.providers ?? [];
  const hasChibi = providers.some((p) => p.provider.kind === "chibi");

  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<VoiceProviderConfig | null>(null);
  const [probingId, setProbingId] = useState<string | null>(null);

  const [uploadName, setUploadName] = useState("");
  const [uploadId, setUploadId] = useState("");
  const [uploadVoices, setUploadVoices] = useState("");
  const [uploading, setUploading] = useState(false);
  const [importUrl, setImportUrl] = useState("");
  const [importName, setImportName] = useState("");
  const [importId, setImportId] = useState("");
  const [importing, setImporting] = useState(false);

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
    if (!(await confirmAsk(`音声プロバイダー「${ps.provider.name}」を削除しますか？`, { ok: "削除", destructive: true }))) return;
    try {
      if (!(await deleteUnlessUsed((force) => api.deleteVoiceProvider(ps.provider.id, force), (m) => confirmAsk(m, { ok: "削除", destructive: true })))) return;
      await refreshAll();
      toast(`「${ps.provider.name}」を削除しました`, "success");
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
      if (!(await deleteUnlessUsed((force) => api.deleteVoiceModel(providerId, modelId, force), (m) => confirmAsk(m, { ok: "削除", destructive: true })))) return;
      await refreshAll();
      toast(`「${label}」を削除しました`, "success");
    } catch (e) {
      report(e);
    }
  };

  return (
    <View style={{ gap: 16, borderTopWidth: 1, borderTopColor: t.cardBorder, paddingTop: 20 }}>
      <View style={{ gap: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Mic size={16} color={t.subtle} />
          <H2>音声プロバイダー</H2>
        </View>
        <Hint small>speech.cpp や内蔵 chibi-tts（FT 済み .gguf アップロード）を登録します。使う ASR / TTS の割り当ては「音声」タブで行います</Hint>
        <View style={{ alignItems: "flex-end" }}>
          <Button icon={Plus} onPress={() => setAdding(true)}>
            音声プロバイダーを追加
          </Button>
        </View>
      </View>

      {providers.map((ps) => {
        const p = ps.provider;
        const customModels = ps.models.filter((m) => m.source !== "builtin" && m.source !== "remote");
        const asrCount = ps.models.filter((m) => m.task === "asr").length;
        const vadCount = ps.models.filter((m) => m.task === "vad").length;
        const ttsCount = ps.models.filter((m) => m.task === "tts").length;
        return (
          <Card key={p.id} padding={16} style={{ gap: 12 }}>
            <View style={{ gap: 4 }}>
              <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                <Txt style={{ fontSize: 16, lineHeight: 24, fontWeight: "500" }}>{p.name}</Txt>
                <Badge>{p.kind}</Badge>
                {p.autoSeeded && <Badge tone="amber">自動登録</Badge>}
                <Badge tone={ps.connected ? "green" : "amber"}>{ps.connected ? "接続中" : "未接続"}</Badge>
              </View>
              {p.kind === "speech.cpp" ? (
                <Text numberOfLines={1} style={{ fontFamily: mono, fontSize: 12, lineHeight: 16, color: t.subtle }}>
                  {p.baseUrl}
                </Text>
              ) : (
                <Hint small>内蔵 WASM ランタイム · 既定量子化: {p.defaultQuant ?? "int8"}</Hint>
              )}
              <Hint small>TTS {ttsCount} 件 · ASR {asrCount} 件 · VAD {vadCount} 件</Hint>
              {ps.error && <Hint small>{ps.error}</Hint>}
            </View>

            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
              <Button size="sm" icon={RefreshCw} loading={probingId === p.id} onPress={() => void probeOne(p.id)}>
                接続・モデル確認
              </Button>
              <Button size="sm" variant="ghost" icon={Pencil} onPress={() => setEditing(p)} accessibilityLabel="編集" />
              {providers.length > 1 && (
                <Button size="sm" variant="danger" icon={Trash2} accessibilityLabel="削除" onPress={() => void removeProvider(ps)} />
              )}
            </View>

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
          </Card>
        );
      })}

      {adding && <VoiceProviderModal hasChibi={hasChibi} onClose={() => setAdding(false)} />}
      {editing && <VoiceProviderModal initial={editing} hasChibi={hasChibi} onClose={() => setEditing(null)} />}
    </View>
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
  const { api } = useClient();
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
        <Footer>
          <Button onPress={onClose}>キャンセル</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={kind === "speech.cpp" && !baseUrl.trim()}
            onPress={() => void submit()}
          >
            {initial ? "保存" : "追加"}
          </Button>
        </Footer>
      }
    >
      {!initial && (
        <Field label="種類">
          <Select<"speech.cpp" | "chibi">
            title="種類"
            value={kind}
            onChange={setKind}
            options={[
              { value: "speech.cpp", label: "speech.cpp（外部サーバー）" },
              { value: "chibi", label: `chibi（内蔵 WASM ランタイム）${hasChibi ? " — 登録済み" : ""}`, disabled: hasChibi },
            ]}
          />
        </Field>
      )}
      {!initial && (
        <Field label="ID（任意）" hint="小文字英数字と - _ .">
          <Input value={id} onChangeText={setId} placeholder={kind === "chibi" ? "chibi" : "speech-local"} autoCapitalize="none" autoCorrect={false} style={{ fontFamily: mono }} />
        </Field>
      )}
      <Field label="表示名">
        <Input value={name} onChangeText={setName} placeholder={kind === "chibi" ? "chibi (内蔵)" : "speech.cpp"} />
      </Field>
      {kind === "speech.cpp" ? (
        <Field label="サーバー URL">
          <Input value={baseUrl} onChangeText={setBaseUrl} placeholder={DEFAULT_BASE_URL} autoCapitalize="none" autoCorrect={false} keyboardType="url" style={{ fontFamily: mono }} />
        </Field>
      ) : (
        <Field label="既定の量子化" hint="サーバー実行では音質重視の int8 が既定です">
          <Select<"int8" | "int4">
            title="既定の量子化"
            value={defaultQuant}
            onChange={setDefaultQuant}
            options={[
              { value: "int8", label: "int8（約 5 MB・高音質）" },
              { value: "int4", label: "int4（約 3 MB・超軽量）" },
            ]}
          />
        </Field>
      )}
    </Modal>
  );
}
