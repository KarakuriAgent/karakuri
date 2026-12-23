import { useEffect, useMemo, useState } from "react";
import { Activity, KeyRound, Pencil, Plus, Search, Sparkles, Trash2 } from "lucide-react";
import { api, type CatalogProvider, type ModelCandidate, type ProviderConfig } from "../lib/api";
import { useApp } from "../lib/store";
import { Badge, Button, Card, Checkbox, EmptyState, Field, Input, Modal, numOrUndef, Select, Textarea, cx } from "../components/ui";
import { VoiceProvidersSection } from "./VoiceProvidersSection";

const KINDS = ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai", "mistral-conversations"];

export function ProvidersTab() {
  const { providers, models, reloadConfig, toast, report } = useApp();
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
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-medium">AI（LLM）プロバイダー</h2>
          <p className="mt-0.5 text-xs text-zinc-500">チャットや Bot が使う言語モデルの接続先</p>
        </div>
        <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
          プロバイダーを追加
        </Button>
      </div>

      {providers.length === 0 && (
        <EmptyState title="プロバイダーがありません">Anthropic などのカタログから追加するか、OpenAI 互換のエンドポイントを登録してください。</EmptyState>
      )}

      {providers.map((p) => {
        const count = models.filter((m) => m.providerId === p.id).length;
        return (
          <Card key={p.id} className="p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{p.id}</span>
                  <Badge>{p.kind}</Badge>
                  {p.catalog && <Badge tone="blue">カタログ: {p.catalog}</Badge>}
                  {p.autoSeeded && <Badge tone="amber">自動登録</Badge>}
                  {p.hasApiKey ? <Badge tone="green">API キー設定済み</Badge> : p.apiKeyEnv ? <Badge>env: {p.apiKeyEnv}</Badge> : <Badge>キーなし</Badge>}
                </div>
                <div className="mt-1 truncate font-mono text-xs text-zinc-500">{p.baseUrl}</div>
                <div className="mt-1 text-xs text-zinc-500">モデル {count} 件</div>
              </div>
              <div className="flex flex-wrap gap-1">
                <Button size="sm" icon={<Sparkles className="size-3.5" />} onClick={() => setDiscoverFor(p)}>
                  モデル取得
                </Button>
                <Button size="sm" icon={<Activity className="size-3.5" />} loading={testing === p.id} disabled={count === 0} onClick={() => test(p)}>
                  接続テスト
                </Button>
                <Button size="sm" variant="ghost" icon={<KeyRound className="size-3.5" />} onClick={() => setKeyFor(p)}>
                  API キー
                </Button>
                <Button size="sm" variant="ghost" icon={<Pencil className="size-3.5" />} onClick={() => setEditing(p)} aria-label="編集" />
                <Button
                  size="sm"
                  variant="danger"
                  icon={<Trash2 className="size-3.5" />}
                  aria-label="削除"
                  onClick={async () => {
                    if (!confirm(`プロバイダー「${p.id}」を削除しますか？`)) return;
                    try {
                      await api.deleteProvider(p.id);
                      await reloadConfig();
                    } catch (e) {
                      report(e);
                    }
                  }}
                />
              </div>
            </div>
          </Card>
        );
      })}

      {adding && <AddProviderModal onClose={() => setAdding(false)} />}
      {editing && <ProviderForm initial={editing} onClose={() => setEditing(null)} />}
      {keyFor && <ApiKeyModal provider={keyFor} onClose={() => setKeyFor(null)} />}
      {discoverFor && <DiscoverModal provider={discoverFor} onClose={() => setDiscoverFor(null)} />}

      <VoiceProvidersSection />
    </div>
  );
}

function AddProviderModal({ onClose }: { onClose(): void }) {
  const [mode, setMode] = useState<"catalog" | "custom">("catalog");
  if (mode === "custom") return <ProviderForm onClose={onClose} onBack={() => setMode("catalog")} />;
  return <CatalogForm onClose={onClose} onCustom={() => setMode("custom")} />;
}

function CatalogForm({ onClose, onCustom }: { onClose(): void; onCustom(): void }) {
  const { providers, reloadConfig, toast, report } = useApp();
  const [catalog, setCatalog] = useState<CatalogProvider[]>([]);
  const [sel, setSel] = useState("");
  const [id, setId] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.catalogProviders().then(setCatalog, report);
  }, [report]);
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
        <>
          <Button variant="ghost" onClick={onCustom} className="mr-auto">
            カスタム（OpenAI 互換など）
          </Button>
          <Button onClick={onClose}>キャンセル</Button>
          <Button variant="primary" onClick={submit} loading={busy} disabled={!entry}>
            追加
          </Button>
        </>
      }
    >
      <Field label="カタログ" hint="pi-ai の組み込みカタログ。接続先と API 形式が自動で設定されます">
        <Select value={sel} onChange={(e) => setSel(e.target.value)}>
          <option value="">選択してください</option>
          {catalog.map((c) => (
            <option key={c.catalog} value={c.catalog} disabled={providers.some((p) => p.id === c.catalog)}>
              {c.catalog}
            </option>
          ))}
        </Select>
      </Field>
      {entry && (
        <>
          <div className="rounded-lg bg-zinc-50 px-3 py-2 font-mono text-xs text-zinc-600 dark:bg-zinc-800/60 dark:text-zinc-400">
            {entry.kind} · {entry.baseUrl}
          </div>
          <Field label="ID" hint={`省略時は ${entry.catalog}`}>
            <Input value={id} onChange={(e) => setId(e.target.value)} placeholder={entry.catalog} />
          </Field>
          <Field label="API キー" hint={`空なら環境変数 ${entry.envKey ?? ""} を使います。保存時に暗号化されます`}>
            <Input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} autoComplete="off" />
          </Field>
        </>
      )}
    </Modal>
  );
}

function ProviderForm({ initial, onClose, onBack }: { initial?: ProviderConfig; onClose(): void; onBack?(): void }) {
  const { plugins, reloadConfig, toast, report } = useApp();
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
        <>
          {onBack && (
            <Button variant="ghost" onClick={onBack} className="mr-auto">
              ← カタログから選ぶ
            </Button>
          )}
          <Button onClick={onClose}>キャンセル</Button>
          <Button variant="primary" onClick={submit} loading={busy} disabled={!baseUrl.trim() || (!initial && !id.trim())}>
            保存
          </Button>
        </>
      }
    >
      {!initial && (
        <Field label="ID" hint="英数字と . _ : / -">
          <Input value={id} onChange={(e) => setId(e.target.value)} placeholder="my-server" />
        </Field>
      )}
      <Field label="API 形式">
        <Select value={kind} onChange={(e) => setKind(e.target.value)}>
          {[...new Set([kind, ...KINDS])].map((k) => (
            <option key={k}>{k}</option>
          ))}
        </Select>
      </Field>
      <Field label="Base URL" hint="OpenAI 互換なら /v1 まで（例: http://127.0.0.1:8000/v1）">
        <Input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://..." />
      </Field>
      <Field label="API キーの環境変数（任意）" hint="API キーは保存後に「API キー」から設定することもできます">
        <Input value={apiKeyEnv} onChange={(e) => setApiKeyEnv(e.target.value)} placeholder="OPENAI_API_KEY" />
      </Field>
      <Field label="追加ヘッダー（JSON・任意）">
        <Textarea rows={3} value={headers} onChange={(e) => setHeaders(e.target.value)} placeholder='{"X-Title": "karakuri"}' className="font-mono text-xs" />
      </Field>
      {toolPlugins.length > 0 && (
      <Field label="道具" hint="任せると、このプロバイダーのモデルには、Bot で選んだ道具を渡しません">
        <Select value={toolsBy} onChange={(e) => setToolsBy(e.target.value)}>
          <option value="">Bot ごとに選ぶ</option>
          {toolPlugins.map((x) => (
            <option key={x.id} value={x.id}>
              プラグイン「{x.name}」に任せる
            </option>
          ))}
        </Select>
      </Field>
      )}
      <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
        <div className="mb-3 text-[13px] font-medium">モデル取得時の既定値</div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="コンテキスト長">
            <Input inputMode="numeric" value={ctx} onChange={(e) => setCtx(e.target.value)} placeholder="32768" />
          </Field>
          <Field label="最大出力トークン">
            <Input inputMode="numeric" value={maxTok} onChange={(e) => setMaxTok(e.target.value)} placeholder="8192" />
          </Field>
        </div>
        <div className="mt-3 flex gap-5">
          <Checkbox label="推論（thinking）対応" checked={reasoning} onChange={setReasoning} />
          <Checkbox label="画像入力" checked={image} onChange={setImage} />
        </div>
      </div>
    </Modal>
  );
}

function ApiKeyModal({ provider, onClose }: { provider: ProviderConfig; onClose(): void }) {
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
        <>
          {provider.hasApiKey && (
            <Button variant="danger" className="mr-auto" onClick={() => run(() => api.deleteProviderSecret(provider.id), "API キーを削除しました")}>
              削除
            </Button>
          )}
          <Button onClick={onClose}>キャンセル</Button>
          <Button variant="primary" loading={busy} disabled={!key.trim()} onClick={() => run(() => api.setProviderSecret(provider.id, key.trim()), "API キーを保存しました")}>
            保存
          </Button>
        </>
      }
    >
      <p className="text-sm text-zinc-500">
        {provider.hasApiKey ? "設定済みです。新しい値を入れると上書きします。" : "未設定です。"}
        保存した値はサーバーで暗号化され、画面には二度と表示されません。
        {provider.apiKeyEnv && ` 未設定のときは環境変数 ${provider.apiKeyEnv} を使います。`}
      </p>
      <Input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="sk-..." autoComplete="off" autoFocus />
    </Modal>
  );
}

function DiscoverModal({ provider, onClose }: { provider: ProviderConfig; onClose(): void }) {
  const { reloadConfig, toast, report } = useApp();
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
  }, [provider.id]);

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

  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={`モデルを取得: ${provider.id}`}
      footer={
        <>
          <span className="mr-auto self-center text-sm text-zinc-500">{picked.size} 件選択</span>
          <Button onClick={onClose}>閉じる</Button>
          <Button variant="primary" loading={busy} disabled={picked.size === 0} onClick={register}>
            {updating === 0 ? "登録" : updating === picked.size ? "更新" : "登録・更新"}
          </Button>
        </>
      }
    >
      {error && <div className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950/50 dark:text-red-300">{error}</div>}
      {warning && (
        <div className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
          {warning}
          <br />
          代わりに組み込みの一覧を表示しています。新しいモデルは含まれません。
        </div>
      )}
      {!items && !error && <p className="text-sm text-zinc-500">読み込み中…</p>}
      {items && (
        <>
          <div className="relative">
            <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-zinc-400" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="絞り込み" className="pl-9" />
          </div>
          {items.some((m) => m.registered) && (
            <p className="text-xs text-zinc-500">登録済みのモデルは、プロバイダーから届いた内容（コンテキスト長、思考の深さなど）で上書きします。残したいものはチェックを外してください。</p>
          )}
          <div className="divide-y divide-zinc-100 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
            {shown.map((m) => (
              <label key={m.modelId} className={"flex cursor-pointer items-center gap-3 px-3 py-2 text-sm hover:bg-zinc-50 dark:hover:bg-zinc-800/50"}>
                <input
                  type="checkbox"
                  className="size-4 accent-zinc-900 dark:accent-zinc-100"
                  checked={picked.has(m.modelId)}
                  onChange={(e) =>
                    setPicked((s) => {
                      const n = new Set(s);
                      if (e.target.checked) n.add(m.modelId);
                      else n.delete(m.modelId);
                      return n;
                    })
                  }
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-mono text-[13px]">{m.modelId}</div>
                  {m.name && m.name !== m.modelId && <div className="truncate text-xs text-zinc-500">{m.name}</div>}
                </div>
                <div className="flex shrink-0 gap-1">
                  {m.reasoning && <Badge tone="blue">思考</Badge>}
                  {m.input.includes("image") && <Badge>画像</Badge>}
                  {m.contextGuessed ? <Badge tone="amber">長さ不明（仮 {Math.round(m.contextWindow / 1000)}K）</Badge> : <Badge>{Math.round(m.contextWindow / 1000)}K</Badge>}
                  {m.registered && <Badge tone="green">登録済み</Badge>}
                </div>
              </label>
            ))}
            {shown.length === 0 && <p className="px-3 py-4 text-sm text-zinc-500">該当なし</p>}
          </div>
        </>
      )}
    </Modal>
  );
}
