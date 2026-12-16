import { useEffect, useId, useState } from "react";
import { Loader2 } from "lucide-react";
import { api, type ToolPrompt, type ToolPromptResult, type ToolProviderView } from "../lib/api";
import { useApp } from "../lib/store";
import { Button, Field, Input, Modal } from "../components/ui";

type Found = { provider: ToolProviderView; prompts?: ToolPrompt[]; error?: string };

/** サーバーが用意した定型文を選び、入力欄に入れる */
export function PromptPicker({ providers, onPick, onClose }: { providers: ToolProviderView[]; onPick(r: ToolPromptResult): void; onClose(): void }) {
  const { report } = useApp();
  const [found, setFound] = useState<Found[]>(() => providers.map((provider) => ({ provider })));
  const [chosen, setChosen] = useState<{ id: string; prompt: ToolPrompt } | null>(null);
  const [args, setArgs] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    for (const { provider } of found) {
      const put = (v: Partial<Found>) => live && setFound((cur) => cur.map((f) => (f.provider.id === provider.id ? { ...f, ...v } : f)));
      api.toolPrompts(provider.id).then((prompts) => put({ prompts }), (e: Error) => put({ error: e.message }));
    }
    return () => void (live = false);
  }, []);

  const use = async (id: string, prompt: ToolPrompt, values: Record<string, string>) => {
    setBusy(`${id}/${prompt.name}`);
    try {
      onPick(await api.toolPrompt(id, prompt.name, Object.fromEntries(Object.entries(values).filter(([, v]) => v !== ""))));
    } catch (e) {
      report(e);
    } finally {
      setBusy(null);
    }
  };

  if (chosen) {
    const { id, prompt } = chosen;
    return (
      <Modal
        open
        onClose={onClose}
        title={prompt.label ?? prompt.name}
        footer={
          <>
            <Button onClick={() => setChosen(null)}>戻る</Button>
            <Button variant="primary" loading={!!busy} disabled={prompt.args.some((a) => a.required && !args[a.name]?.trim())} onClick={() => void use(id, prompt, args)}>
              入力欄に入れる
            </Button>
          </>
        }
      >
        {prompt.description && <p className="text-sm text-zinc-500">{prompt.description}</p>}
        {prompt.args.map((a) => (
          <Field key={a.name} label={`${a.name}${a.required ? "" : "（任意）"}`} hint={a.description}>
            <ArgInput providerId={id} prompt={prompt.name} arg={a.name} args={args} onChange={(v) => setArgs((cur) => ({ ...cur, [a.name]: v }))} />
          </Field>
        ))}
      </Modal>
    );
  }

  return (
    <Modal open onClose={onClose} title="定型文">
      <p className="text-xs text-zinc-500">選ぶと入力欄に入ります。送る前に、読んで直せます。</p>
      {found.map((f) => (
        <section key={f.provider.id} className="space-y-1">
          <h3 className="text-[13px] font-medium text-zinc-700 dark:text-zinc-300">{f.provider.name}</h3>
          {f.error ? (
            <p className="text-sm text-red-700 dark:text-red-300">{f.error}</p>
          ) : !f.prompts ? (
            <Loader2 className="size-4 animate-spin text-zinc-500" />
          ) : f.prompts.length === 0 ? (
            <p className="text-sm text-zinc-500">定型文はありません</p>
          ) : (
            f.prompts.map((x) => (
              <button
                key={x.name}
                className="block w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-zinc-100 disabled:opacity-60 dark:hover:bg-zinc-800"
                disabled={!!busy}
                onClick={() => {
                  if (!x.args.length) return void use(f.provider.id, x, {});
                  setArgs({});
                  setChosen({ id: f.provider.id, prompt: x });
                }}
              >
                <span className="flex items-center gap-2 font-medium">
                  {x.label ?? x.name}
                  {busy === `${f.provider.id}/${x.name}` && <Loader2 className="size-3.5 animate-spin" />}
                </span>
                {x.description && <span className="line-clamp-2 text-xs text-zinc-500">{x.description}</span>}
              </button>
            ))
          )}
        </section>
      ))}
    </Modal>
  );
}

/** サーバーが補完に対応していれば、候補を出す */
function ArgInput({ providerId, prompt, arg, args, onChange }: { providerId: string; prompt: string; arg: string; args: Record<string, string>; onChange(v: string): void }) {
  const list = useId();
  const [options, setOptions] = useState<string[]>([]);
  const value = args[arg] ?? "";
  useEffect(() => {
    let live = true;
    const { [arg]: _own, ...others } = args;
    const timer = setTimeout(() => {
      api.completeToolPrompt(providerId, { name: prompt, arg, value, args: others }).then((v) => live && setOptions(v), () => {});
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [providerId, prompt, arg, value]);
  return (
    <>
      <Input list={list} value={value} onChange={(e) => onChange(e.target.value)} />
      <datalist id={list}>
        {options.map((o) => (
          <option key={o} value={o} />
        ))}
      </datalist>
    </>
  );
}
