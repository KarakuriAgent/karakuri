// Web の settings/ProvidersTab.tsx を移したもの
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { Activity, Check, KeyRound, Pencil, Plus, Search, Sparkles, Trash2 } from "lucide-react-native";
import type { CatalogProvider, ModelCandidate, ProviderConfig } from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { Badge, Button, Card, Checkbox, confirmAsk, EmptyState, Field, H2, Hint, Input, Modal, mono, numOrUndef, Select, Textarea, Txt } from "../ui/kit";
import { useTheme } from "../ui/theme";
import { VoiceProvidersSection } from "./VoiceProvidersSection";

const KINDS = ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai", "mistral-conversations"];

/** モーダルの下のボタン。幅が足りないときは折り返す */
function Footer({ children }: { children: ReactNode }) {
  return <View style={{ flex: 1, flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", alignItems: "center", gap: 8 }}>{children}</View>;
}

export function ProvidersTab() {
  const { api } = useClient();
  const { providers, models, reloadConfig, toast, report } = useApp();
  const t = useTheme();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<ProviderConfig | null>(null);
  const [keyFor, setKeyFor] = useState<ProviderConfig | null>(null);
  const [discoverFor, setDiscoverFor] = useState<ProviderConfig | null>(null);
  const [testing, setTesting] = useState<string | null>(null);

  const test = async (p: ProviderConfig) => {
    setTesting(p.id);
    try {
      const r = await api.testProvider(p.id);
      if (r.ok) toast(`${r.modelId}: OK（${r.latencyMs} ms）${r.text ? ` 「${r.text.slice(0, 40)}」` : ""}`, "success");
      else toast(`${r.modelId}: 失敗 — ${r.error}`, "error");
    } catch (e) {
      report(e);
    } finally {
      setTesting(null);
    }
  };

  return (
    <View style={{ gap: 16 }}>
      <View style={{ gap: 8 }}>
        <H2>AI（LLM）プロバイダー</H2>
        <Hint small>チャットや Bot が使う言語モデルの接続先</Hint>
        <View style={{ alignItems: "flex-end" }}>
          <Button variant="primary" icon={Plus} onPress={() => setAdding(true)}>
            プロバイダーを追加
          </Button>
        </View>
      </View>

      {providers.length === 0 && (
        <EmptyState title="プロバイダーがありません">Anthropic などのカタログから追加するか、OpenAI 互換のエンドポイントを登録してください。</EmptyState>
      )}

      {providers.map((p) => {
        const count = models.filter((m) => m.providerId === p.id).length;
        return (
          <Card key={p.id} padding={16} style={{ gap: 12 }}>
            <View style={{ gap: 4 }}>
              <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                <Txt style={{ fontSize: 16, lineHeight: 24, fontWeight: "500" }}>{p.id}</Txt>
                <Badge>{p.kind}</Badge>
                {p.catalog && <Badge tone="blue">カタログ: {p.catalog}</Badge>}
                {p.autoSeeded && <Badge tone="amber">自動登録</Badge>}
                {p.hasApiKey ? <Badge tone="green">API キー設定済み</Badge> : p.apiKeyEnv ? <Badge>env: {p.apiKeyEnv}</Badge> : <Badge>キーなし</Badge>}
              </View>
              <Text numberOfLines={1} style={{ fontFamily: mono, fontSize: 12, lineHeight: 16, color: t.subtle }}>
                {p.baseUrl}
              </Text>
              <Hint small>モデル {count} 件</Hint>
            </View>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
              <Button size="sm" icon={Sparkles} onPress={() => setDiscoverFor(p)}>
                モデル取得
              </Button>
              <Button size="sm" icon={Activity} loading={testing === p.id} disabled={count === 0} onPress={() => void test(p)}>
                接続テスト
              </Button>
              <Button size="sm" variant="ghost" icon={KeyRound} onPress={() => setKeyFor(p)}>
                API キー
              </Button>
              <Button size="sm" variant="ghost" icon={Pencil} onPress={() => setEditing(p)} accessibilityLabel="編集" />
              <Button
                size="sm"
                variant="danger"
                icon={Trash2}
                accessibilityLabel="削除"
                onPress={async () => {
                  if (!(await confirmAsk(`プロバイダー「${p.id}」を削除しますか？`, { ok: "削除", destructive: true }))) return;
                  try {
                    await api.deleteProvider(p.id);
                    await reloadConfig();
                  } catch (e) {
                    report(e);
                  }
                }}
              />
            </View>
          </Card>
        );
      })}

      {adding && <AddProviderModal onClose={() => setAdding(false)} />}
      {editing && <ProviderForm initial={editing} onClose={() => setEditing(null)} />}
      {keyFor && <ApiKeyModal provider={keyFor} onClose={() => setKeyFor(null)} />}
      {discoverFor && <DiscoverModal provider={discoverFor} onClose={() => setDiscoverFor(null)} />}

      <VoiceProvidersSection />
    </View>
  );
}

function AddProviderModal({ onClose }: { onClose(): void }) {
  const [mode, setMode] = useState<"catalog" | "custom">("catalog");
  if (mode === "custom") return <ProviderForm onClose={onClose} onBack={() => setMode("catalog")} />;
  return <CatalogForm onClose={onClose} onCustom={() => setMode("custom")} />;
}

function CatalogForm({ onClose, onCustom }: { onClose(): void; onCustom(): void }) {
  const { api } = useClient();
  const { providers, reloadConfig, toast, report } = useApp();
  const t = useTheme();
  const [catalog, setCatalog] = useState<CatalogProvider[]>([]);
  const [sel, setSel] = useState("");
  const [id, setId] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.catalogProviders().then(setCatalog, report);
  }, [api, report]);
  const entry = catalog.find((c) => c.catalog === sel);

  const submit = async () => {
    if (!entry) return;
    setBusy(true);
    try {
      const p = await api.createProviderFromCatalog({ catalog: entry.catalog, id: id.trim() || undefined });
      if (apiKey.trim()) await api.setProviderSecret(p.id, apiKey.trim());
      await reloadConfig();
      toast(`${p.id} を追加しました。「モデル取得」から使うモデルを選んでください`, "success");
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
      title="プロバイダーを追加"
      footer={
        <Footer>
          <Button variant="ghost" onPress={onCustom} style={{ marginRight: "auto" }}>
            カスタム（OpenAI 互換など）
          </Button>
          <Button onPress={onClose}>キャンセル</Button>
          <Button variant="primary" onPress={() => void submit()} loading={busy} disabled={!entry}>
            追加
          </Button>
        </Footer>
      }
    >
      <Field label="カタログ" hint="pi-ai の組み込みカタログ。接続先と API 形式が自動で設定されます">
        <Select
          title="カタログ"
          placeholder="選択してください"
          value={sel || undefined}
          options={catalog.map((c) => ({ value: c.catalog, label: c.catalog, disabled: providers.some((p) => p.id === c.catalog) }))}
          onChange={setSel}
        />
      </Field>
      {entry && (
        <>
          <Text style={{ borderRadius: 8, backgroundColor: t.secondaryHover, paddingHorizontal: 12, paddingVertical: 8, fontFamily: mono, fontSize: 12, lineHeight: 16, color: t.muted }}>
            {entry.kind} · {entry.baseUrl}
          </Text>
          <Field label="ID" hint={`省略時は ${entry.catalog}`}>
            <Input value={id} onChangeText={setId} placeholder={entry.catalog} autoCapitalize="none" autoCorrect={false} />
          </Field>
          <Field label="API キー" hint={`空なら環境変数 ${entry.envKey ?? ""} を使います。保存時に暗号化されます`}>
            <Input secureTextEntry value={apiKey} onChangeText={setApiKey} autoComplete="off" autoCapitalize="none" autoCorrect={false} />
          </Field>
        </>
      )}
    </Modal>
  );
}

function ProviderForm({ initial, onClose, onBack }: { initial?: ProviderConfig; onClose(): void; onBack?(): void }) {
  const { api } = useClient();
  const { plugins, reloadConfig, toast, report } = useApp();
  const t = useTheme();
  const [id, setId] = useState(initial?.id ?? "");
  const [kind, setKind] = useState(initial?.kind ?? "openai-completions");
  const [baseUrl, setBaseUrl] = useState(initial?.baseUrl ?? "");
  const [apiKeyEnv, setApiKeyEnv] = useState(initial?.apiKeyEnv ?? "");
  const [headers, setHeaders] = useState(initial?.headers ? JSON.stringify(initial.headers, null, 2) : "");
  const [ctx, setCtx] = useState(String(initial?.modelDefaults?.contextWindow ?? ""));
  const [maxTok, setMaxTok] = useState(String(initial?.modelDefaults?.maxTokens ?? ""));
  const [reasoning, setReasoning] = useState(initial?.modelDefaults?.reasoning ?? false);
  const [image, setImage] = useState(initial?.modelDefaults?.input?.includes("image") ?? false);
  const [toolsBy, setToolsBy] = useState(initial?.toolsBy ?? "");
  const toolPlugins = plugins.plugins.filter((x) => x.capabilities.includes("tools:call")).map((x) => ({ id: x.id, name: x.name }));
  if (toolsBy && !toolPlugins.some((x) => x.id === toolsBy)) toolPlugins.push({ id: toolsBy, name: toolsBy });
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    try {
      let h: Record<string, string> | undefined;
      if (headers.trim()) {
        try {
          h = JSON.parse(headers);
        } catch {
          throw new Error("ヘッダーは JSON で入力してください");
        }
      }
      const body: Partial<ProviderConfig> = {
        kind,
        baseUrl: baseUrl.trim(),
        catalog: initial?.catalog,
        apiKeyEnv: apiKeyEnv.trim() || undefined,
        headers: h,
        toolsBy: toolsBy || undefined,
        modelDefaults: {
          ...initial?.modelDefaults, // この画面にない項目を消さない
          contextWindow: numOrUndef(ctx),
          maxTokens: numOrUndef(maxTok),
          reasoning,
          input: image ? ["text", "image"] : ["text"],
        },
      };
      if (initial) await api.updateProvider(initial.id, body);
      else await api.createProvider({ ...body, id: id.trim() });
      await reloadConfig();
      toast("保存しました", "success");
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
      title={initial ? `プロバイダーを編集: ${initial.id}` : "カスタムプロバイダー"}
      footer={
        <Footer>
          {onBack && (
            <Button variant="ghost" onPress={onBack} style={{ marginRight: "auto" }}>
              ← カタログから選ぶ
            </Button>
          )}
          <Button onPress={onClose}>キャンセル</Button>
          <Button variant="primary" onPress={() => void submit()} loading={busy} disabled={!baseUrl.trim() || (!initial && !id.trim())}>
            保存
          </Button>
        </Footer>
      }
    >
      {!initial && (
        <Field label="ID" hint="英数字と . _ : / -">
          <Input value={id} onChangeText={setId} placeholder="my-server" autoCapitalize="none" autoCorrect={false} />
        </Field>
      )}
      <Field label="API 形式">
        <Select title="API 形式" value={kind} options={[...new Set([kind, ...KINDS])].map((k) => ({ value: k, label: k }))} onChange={setKind} />
      </Field>
      <Field label="Base URL" hint="OpenAI 互換なら /v1 まで（例: http://127.0.0.1:8000/v1）">
        <Input value={baseUrl} onChangeText={setBaseUrl} placeholder="https://..." autoCapitalize="none" autoCorrect={false} keyboardType="url" />
      </Field>
      <Field label="API キーの環境変数（任意）" hint="API キーは保存後に「API キー」から設定することもできます">
        <Input value={apiKeyEnv} onChangeText={setApiKeyEnv} placeholder="OPENAI_API_KEY" autoCapitalize="characters" autoCorrect={false} />
      </Field>
      <Field label="追加ヘッダー（JSON・任意）">
        <Textarea
          rows={3}
          value={headers}
          onChangeText={setHeaders}
          placeholder='{"X-Title": "karakuri"}'
          autoCapitalize="none"
          autoCorrect={false}
          style={{ fontFamily: mono, fontSize: 12 }}
        />
      </Field>
      {toolPlugins.length > 0 && (
      <Field label="道具" hint="任せると、このプロバイダーのモデルには、Bot で選んだ道具を渡しません">
        <Select title="道具" value={toolsBy} onChange={setToolsBy} options={[{ value: "", label: "Bot ごとに選ぶ" }, ...toolPlugins.map((x) => ({ value: x.id, label: `プラグイン「${x.name}」に任せる` }))]} />
      </Field>
      )}
      <View style={{ borderWidth: 1, borderColor: t.cardBorder, borderRadius: 8, padding: 12, gap: 12 }}>
        <Text style={{ fontSize: 13, lineHeight: 19, fontWeight: "500", color: t.text }}>モデル取得時の既定値</Text>
        {/* Web と同じく、スマホの幅でも 2 列（grid-cols-2 gap-3） */}
        <View style={{ flexDirection: "row", gap: 12 }}>
          <Field label="コンテキスト長" style={{ flex: 1 }}>
            <Input keyboardType="number-pad" value={ctx} onChangeText={setCtx} placeholder="32768" />
          </Field>
          <Field label="最大出力トークン" style={{ flex: 1 }}>
            <Input keyboardType="number-pad" value={maxTok} onChangeText={setMaxTok} placeholder="8192" />
          </Field>
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 20, rowGap: 8 }}>
          <Checkbox label="推論（thinking）対応" checked={reasoning} onChange={setReasoning} />
          <Checkbox label="画像入力" checked={image} onChange={setImage} />
        </View>
      </View>
    </Modal>
  );
}

function ApiKeyModal({ provider, onClose }: { provider: ProviderConfig; onClose(): void }) {
  const { api } = useClient();
  const { reloadConfig, toast, report } = useApp();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<void>, msg: string) => {
    setBusy(true);
    try {
      await fn();
      await reloadConfig();
      toast(msg, "success");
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
      title={`API キー: ${provider.id}`}
      footer={
        <Footer>
          {provider.hasApiKey && (
            <Button variant="danger" style={{ marginRight: "auto" }} onPress={() => void run(() => api.deleteProviderSecret(provider.id), "API キーを削除しました")}>
              削除
            </Button>
          )}
          <Button onPress={onClose}>キャンセル</Button>
          <Button variant="primary" loading={busy} disabled={!key.trim()} onPress={() => void run(() => api.setProviderSecret(provider.id, key.trim()), "API キーを保存しました")}>
            保存
          </Button>
        </Footer>
      }
    >
      <Hint>
        {provider.hasApiKey ? "設定済みです。新しい値を入れると上書きします。" : "未設定です。"}
        保存した値はサーバーで暗号化され、画面には二度と表示されません。
        {provider.apiKeyEnv && ` 未設定のときは環境変数 ${provider.apiKeyEnv} を使います。`}
      </Hint>
      <Input secureTextEntry value={key} onChangeText={setKey} placeholder="sk-..." autoComplete="off" autoCapitalize="none" autoCorrect={false} autoFocus />
    </Modal>
  );
}

/** 一覧の行の、チェックの四角（Web の <input type="checkbox" className="size-4">。kit の Checkbox と同じ形） */
function CheckBoxMark({ checked }: { checked: boolean }) {
  const t = useTheme();
  return (
    <View
      style={{
        width: 16,
        height: 16,
        borderRadius: 3,
        borderWidth: 1,
        borderColor: checked ? t.primary : t.checkBorder,
        backgroundColor: checked ? t.primary : t.field,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      {checked ? <Check size={12} color={t.onPrimary} strokeWidth={3} /> : null}
    </View>
  );
}

function DiscoverModal({ provider, onClose }: { provider: ProviderConfig; onClose(): void }) {
  const { api } = useClient();
  const { reloadConfig, toast, report } = useApp();
  const t = useTheme();
  const [items, setItems] = useState<ModelCandidate[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.discover(provider.id).then(
      ({ models: found, warning: w }) => {
        setItems(found);
        setWarning(w ?? null);
        setPicked(new Set(found.filter((m) => m.registered).map((m) => m.modelId))); // 登録済みのものは更新する
      },
      (e) => setError((e as Error).message),
    );
  }, [api, provider.id]);

  const shown = useMemo(() => (items ?? []).filter((m) => !q || m.modelId.toLowerCase().includes(q.toLowerCase()) || m.name?.toLowerCase().includes(q.toLowerCase())), [items, q]);

  const updating = (items ?? []).filter((m) => m.registered && picked.has(m.modelId)).length;

  const register = async () => {
    setBusy(true);
    try {
      await api.discover(provider.id, [...picked]);
      await reloadConfig();
      toast(`${picked.size} 件のモデルを反映しました`, "success");
      onClose();
    } catch (e) {
      report(e);
    } finally {
      setBusy(false);
    }
  };

  const toggle = (id: string) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={`モデルを取得: ${provider.id}`}
      footer={
        <Footer>
          <Hint style={{ marginRight: "auto" }}>{picked.size} 件選択</Hint>
          <Button onPress={onClose}>閉じる</Button>
          <Button variant="primary" loading={busy} disabled={picked.size === 0} onPress={() => void register()}>
            {updating === 0 ? "登録" : updating === picked.size ? "更新" : "登録・更新"}
          </Button>
        </Footer>
      }
    >
      {error && (
        <Text style={{ borderRadius: 8, backgroundColor: t.tones.red.bg, color: t.tones.red.fg, paddingHorizontal: 12, paddingVertical: 8, fontSize: 14, lineHeight: 20 }}>{error}</Text>
      )}
      {warning && (
        <Text style={{ borderRadius: 8, backgroundColor: t.tones.amber.bg, color: t.tones.amber.fg, paddingHorizontal: 12, paddingVertical: 8, fontSize: 14, lineHeight: 20 }}>
          {warning}
          {"\n"}代わりに組み込みの一覧を表示しています。新しいモデルは含まれません。
        </Text>
      )}
      {!items && !error && <Hint>読み込み中…</Hint>}
      {items && (
        <>
          <View style={{ justifyContent: "center" }}>
            <View style={{ position: "absolute", left: 12, zIndex: 1 }} pointerEvents="none">
              <Search size={16} color={t.placeholder} />
            </View>
            <Input value={q} onChangeText={setQ} placeholder="絞り込み" autoCapitalize="none" autoCorrect={false} style={{ paddingLeft: 36 }} />
          </View>
          {items.some((m) => m.registered) && (
            <Hint small>登録済みのモデルは、プロバイダーから届いた内容（コンテキスト長、思考の深さなど）で上書きします。残したいものはチェックを外してください。</Hint>
          )}
          <View style={{ borderWidth: 1, borderColor: t.cardBorder, borderRadius: 8, overflow: "hidden" }}>
            {shown.map((m, i) => (
              <Pressable
                key={m.modelId}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: picked.has(m.modelId) }}
                onPress={() => toggle(m.modelId)}
                style={({ pressed }) => ({
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 12,
                  paddingHorizontal: 12,
                  paddingVertical: 8,
                  backgroundColor: pressed ? t.hover : "transparent",
                  // divide-zinc-100（ダークは zinc-800）
                  borderTopWidth: i > 0 ? 1 : 0,
                  borderColor: t.hover,
                })}
              >
                <CheckBoxMark checked={picked.has(m.modelId)} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text numberOfLines={1} style={{ fontFamily: mono, fontSize: 13, lineHeight: 20, color: t.text }}>
                    {m.modelId}
                  </Text>
                  {m.name && m.name !== m.modelId && (
                    <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 16, color: t.subtle }}>
                      {m.name}
                    </Text>
                  )}
                </View>
                {/* Web と同じく、バッジは右に並べる（shrink-0） */}
                <View style={{ flexDirection: "row", gap: 4, flexShrink: 0 }}>
                  {m.reasoning && <Badge tone="blue">思考</Badge>}
                  {m.input.includes("image") && <Badge>画像</Badge>}
                  {m.contextGuessed ? <Badge tone="amber">長さ不明（仮 {Math.round(m.contextWindow / 1000)}K）</Badge> : <Badge>{Math.round(m.contextWindow / 1000)}K</Badge>}
                  {m.registered && <Badge tone="green">登録済み</Badge>}
                </View>
              </Pressable>
            ))}
            {shown.length === 0 && <Hint style={{ paddingHorizontal: 12, paddingVertical: 16 }}>該当なし</Hint>}
          </View>
        </>
      )}
    </Modal>
  );
}
