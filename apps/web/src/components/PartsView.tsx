// 部品で作るプラグインの画面を、Web の部品で描く
import { createContext, useContext, useState } from "react";
import { Check, ChevronRight, Loader2 } from "lucide-react";
import { fieldVisible, formInitialValues, formMissing, formSubmitValues, isSafeImageUrl } from "@karakuri/client";
import { useCard, usePartsPage } from "@karakuri/client/react";
import type { CardActionRequest, MessageCard, UiBlock, UiField, UiPage } from "../lib/api";
import { PluginToolAccess } from "../settings/PluginTools";
import { Markdown } from "../chat/Messages";
import { ToolFiles } from "../chat/ToolFiles";
import { Badge, Button, Card, Checkbox, cx, Field, Input, ListInput, Select, Textarea } from "./ui";

/** プラグインの画面の中だけ、そのプラグインの ID */
const PluginContext = createContext<string | undefined>(undefined);

type Act = (req: CardActionRequest) => Promise<boolean>;

export function PartsView({ pluginId, pageId }: { pluginId: string; pageId: string }) {
  const { page, error, busy, act, reload } = usePartsPage(pluginId, pageId);
  if (!page) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-sm text-zinc-500">
        {error ? (
          <div className="space-y-3 text-center">
            <p className="text-red-600 dark:text-red-400">{error}</p>
            <Button size="sm" onClick={() => void reload()}>
              読み直す
            </Button>
          </div>
        ) : (
          <Loader2 className="size-5 animate-spin" />
        )}
      </div>
    );
  }
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl space-y-4 px-4 py-5">
        {page.title && <h2 className="text-lg font-semibold">{page.title}</h2>}
        {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700 dark:bg-red-950/50 dark:text-red-300">{error}</p>}
        <PluginContext.Provider value={pluginId}>
          <Blocks blocks={page.blocks} act={act as Act} busy={busy} />
        </PluginContext.Provider>
      </div>
    </div>
  );
}

/** 道具の結果のカードの中に出す。押す部品（ボタン・フォーム）は出さず、切り替えは見るだけ */
export function PartsBlocks({ page }: { page: UiPage }) {
  return (
    <div className="space-y-3">
      {page.title && <h3 className="text-sm font-semibold">{page.title}</h3>}
      <Blocks blocks={page.blocks} busy={false} />
    </div>
  );
}

/** 発言に添えたカード。答えを待っている間は、枠の色を変える */
/** bare なら、外枠を付けない（システムのお知らせ） */
export function MessageCardView({ messageId, card, bare }: { messageId: string; card: MessageCard; bare?: boolean }) {
  const { act, busy } = useCard(messageId);
  return (
    <div className={cx("w-fit max-w-full min-w-0 space-y-3 sm:max-w-[85%]", bare ? "px-4 py-1" : cx("mt-2 rounded-xl border p-3.5", card.waiting ? "border-amber-400 dark:border-amber-600" : "border-zinc-200 dark:border-zinc-800"))}>
      {card.title && <h3 className="text-sm font-semibold">{card.title}</h3>}
      <Blocks blocks={card.blocks} act={act} busy={busy} />
    </div>
  );
}

/** act がなければ、見るだけ */
function Blocks({ blocks, act, busy }: { blocks: UiBlock[]; act?: Act; busy: boolean }) {
  return (
    <>
      {blocks.map((b, i) => (
        <Block key={i} block={b} act={act} busy={busy} />
      ))}
    </>
  );
}

function Block({ block: b, act, busy }: { block: UiBlock; act?: Act; busy: boolean }) {
  switch (b.type) {
    case "text":
      return (
        <p className={cx("whitespace-pre-wrap", b.style === "title" ? "text-base font-semibold" : b.style === "muted" ? "text-sm text-zinc-500" : "text-sm")}>{b.text}</p>
      );
    case "markdown":
      return <Markdown text={b.text} />;
    case "image":
      return isSafeImageUrl(b.url) ? <img src={b.url} alt={b.alt ?? ""} className="max-h-96 max-w-full rounded-lg" /> : null;
    case "file":
      return <ToolFiles files={[b]} />;
    case "card":
      return (
        <Card className="space-y-3 p-4">
          {b.title && <h3 className="text-sm font-semibold">{b.title}</h3>}
          <Blocks blocks={b.blocks} act={act} busy={busy} />
        </Card>
      );
    case "list":
      return (
        <div className="divide-y divide-zinc-200 overflow-hidden rounded-xl border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
          {b.items.map((it, i) => {
            const body = (
              <>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{it.title}</div>
                  {it.subtitle && <div className="truncate text-xs text-zinc-500">{it.subtitle}</div>}
                </div>
                {it.badge && <Badge tone={it.badge.tone}>{it.badge.text}</Badge>}
                {it.action && act && <ChevronRight className="size-4 shrink-0 text-zinc-400" />}
              </>
            );
            return it.action && act ? (
              <button
                key={i}
                className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left hover:bg-zinc-50 disabled:opacity-60 dark:hover:bg-zinc-800/60"
                disabled={busy}
                onClick={() => void act({ action: it.action! })}
              >
                {body}
              </button>
            ) : (
              <div key={i} className="flex items-center gap-3 px-3.5 py-2.5">
                {body}
              </div>
            );
          })}
        </div>
      );
    case "table":
      return (
        <div className="overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
          <table className="w-full text-sm">
            <thead className="bg-zinc-50 text-left text-xs text-zinc-500 dark:bg-zinc-900">
              <tr>
                {b.columns.map((c, i) => (
                  <th key={i} className="px-3 py-2 font-medium">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
              {b.rows.map((r, i) => (
                <tr key={i}>
                  {r.map((c, j) => (
                    <td key={j} className="px-3 py-2 align-top">
                      {c}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "stats":
      return (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {b.items.map((s, i) => (
            <Card key={i} className="px-3.5 py-3">
              <div className="text-xs text-zinc-500">{s.label}</div>
              <div className="mt-0.5 truncate text-lg font-semibold">{s.value}</div>
            </Card>
          ))}
        </div>
      );
    case "choices":
      return (
        <div className="space-y-2">
          {b.options.map((o) => (
            <button
              key={o}
              type="button"
              disabled={busy || b.closed || !act}
              aria-pressed={b.answer === o}
              onClick={() => void act?.({ say: o })}
              className={cx(
                "flex w-full items-center gap-2 rounded-lg border px-3 py-2 text-left text-sm [overflow-wrap:anywhere]",
                b.answer === o
                  ? "border-(--accent) font-medium"
                  : b.closed
                    ? "border-zinc-200 text-zinc-400 dark:border-zinc-800 dark:text-zinc-500"
                    : "border-zinc-300 hover:bg-zinc-50 disabled:opacity-60 dark:border-zinc-700 dark:hover:bg-zinc-800/60",
              )}
            >
              <span className="min-w-0 flex-1">{o}</span>
              {b.answer === o && <Check className="size-4 shrink-0 text-(--accent)" aria-label="選んだもの" />}
            </button>
          ))}
          {b.closed ? !b.answer && <p className="text-xs text-zinc-500">選ばずに、会話が進みました</p> : <p className="text-xs text-zinc-500">入力欄に書いて答えることもできます</p>}
        </div>
      );
    case "buttons":
      if (!act) return null;
      return (
        <div className="flex flex-wrap gap-2">
          {b.buttons.map((btn, i) => (
            <Button
              key={i}
              size="sm"
              variant={btn.style === "primary" ? "primary" : btn.style === "danger" ? "danger" : "secondary"}
              disabled={busy}
              onClick={() => (!btn.confirm || confirm(btn.confirm)) && void act({ action: btn.action })}
            >
              {btn.label}
            </Button>
          ))}
        </div>
      );
    case "form":
      if (!act) return null;
      // 画面が作り直されたら、入力も最初の値に戻す
      return <PartsForm key={`${b.id}:${JSON.stringify(b.values ?? {})}`} block={b} act={act} busy={busy} />;
    case "toggle":
      return <Checkbox label={b.label} checked={b.value} disabled={busy || !act} onChange={(v) => void act?.({ action: b.action, value: v })} />;
    case "toolAccess":
      return <ToolAccess tools={b.tools} />;
    case "divider":
      return <hr className="border-zinc-200 dark:border-zinc-800" />;
    default:
      return null;
  }
}

function ToolAccess({ tools }: { tools?: string[] }) {
  const pluginId = useContext(PluginContext);
  return pluginId ? <PluginToolAccess pluginId={pluginId} tools={tools} /> : null;
}

function PartsForm({ block: b, act, busy }: { block: Extract<UiBlock, { type: "form" }>; act: Act; busy: boolean }) {
  const [values, setValues] = useState(() => formInitialValues(b.fields, b.values));
  const set = (name: string, v: unknown) => setValues((cur) => ({ ...cur, [name]: v }));
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    void act({ action: b.submit.action, values: formSubmitValues(b.fields, values) });
  };
  return (
    <form onSubmit={submit} className="space-y-3 rounded-lg bg-zinc-50 p-3.5 dark:bg-zinc-900/70">
      {b.fields
        .filter((f) => fieldVisible(f, values))
        .map((f) => (
          <FormField key={f.name} field={f} value={values[f.name]} onChange={(v) => set(f.name, v)} disabled={busy} />
        ))}
      <div className="flex justify-end">
        <Button type="submit" variant="primary" size="sm" disabled={busy || formMissing(b.fields, values)}>
          {b.submit.label}
        </Button>
      </div>
    </form>
  );
}

function FormField({ field: f, value, onChange, disabled }: { field: UiField; value: unknown; onChange(v: unknown): void; disabled: boolean }) {
  if (f.type === "boolean") {
    return (
      <div className="space-y-1">
        <Checkbox label={<span className="text-sm font-medium">{f.label}</span>} checked={Boolean(value)} onChange={onChange} disabled={disabled} />
        {f.hint && <p className="pl-6 text-xs text-zinc-500">{f.hint}</p>}
      </div>
    );
  }
  const placeholder = f.required ? "必須" : "";
  return (
    <Field label={f.label} hint={f.hint}>
      {f.type === "select" ? (
        <Select value={String(value ?? "")} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
          {(f.options ?? []).map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      ) : f.type === "list" ? (
        <ListInput value={value} onChange={onChange} placeholder={placeholder} disabled={disabled} />
      ) : f.type === "secret" && f.multiline ? (
        <Textarea rows={3} spellCheck={false} className="font-mono" autoComplete="new-password" value={String(value ?? "")} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} disabled={disabled} />
      ) : (
        <Input
          type={f.type === "number" ? "number" : f.type === "url" ? "url" : f.type === "secret" ? "password" : "text"}
          autoComplete={f.type === "secret" ? "new-password" : undefined}
          value={value === undefined || value === null ? "" : String(value)}
          onChange={(e) => {
            const raw = e.target.value;
            onChange(f.type === "number" ? (raw === "" ? undefined : Number(raw)) : raw);
          }}
          placeholder={placeholder}
          disabled={disabled}
        />
      )}
    </Field>
  );
}
