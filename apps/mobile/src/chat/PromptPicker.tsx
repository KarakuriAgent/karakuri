// サーバーが用意した定型文を選び、入力欄に入れる（Web の PromptPicker と同じ）
import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import type { ToolPrompt, ToolPromptResult, ToolProviderView } from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { Button, Field, Hint, Input, Modal } from "../ui/kit";
import { useTheme } from "../ui/theme";

type Found = { provider: ToolProviderView; prompts?: ToolPrompt[]; error?: string };

export function PromptPicker({ providers, onPick, onClose }: { providers: ToolProviderView[]; onPick(r: ToolPromptResult): void; onClose(): void }) {
  const t = useTheme();
  const { api } = useClient();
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
            <Button onPress={() => setChosen(null)}>戻る</Button>
            <Button variant="primary" loading={!!busy} disabled={prompt.args.some((a) => a.required && !args[a.name]?.trim())} onPress={() => void use(id, prompt, args)}>
              入力欄に入れる
            </Button>
          </>
        }
      >
        {prompt.description ? <Hint>{prompt.description}</Hint> : null}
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
      <Hint small>選ぶと入力欄に入ります。送る前に、読んで直せます。</Hint>
      {found.map((f) => (
        <View key={f.provider.id} style={{ gap: 4 }}>
          <Text style={{ fontSize: 13, fontWeight: "500", color: t.label }}>{f.provider.name}</Text>
          {f.error ? (
            <Text style={{ fontSize: 14, color: t.danger }}>{f.error}</Text>
          ) : !f.prompts ? (
            <ActivityIndicator style={{ alignSelf: "flex-start" }} />
          ) : f.prompts.length === 0 ? (
            <Hint>定型文はありません</Hint>
          ) : (
            f.prompts.map((x) => (
              <Pressable
                key={x.name}
                disabled={!!busy}
                onPress={() => {
                  if (!x.args.length) return void use(f.provider.id, x, {});
                  setArgs({});
                  setChosen({ id: f.provider.id, prompt: x });
                }}
                style={({ pressed }) => ({ borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: pressed ? t.hover : "transparent", opacity: busy ? 0.6 : 1 })}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <Text style={{ fontSize: 14, fontWeight: "500", color: t.text }}>{x.label ?? x.name}</Text>
                  {busy === `${f.provider.id}/${x.name}` ? <ActivityIndicator size="small" /> : null}
                </View>
                {x.description ? (
                  <Text numberOfLines={2} style={{ fontSize: 12, color: t.muted }}>
                    {x.description}
                  </Text>
                ) : null}
              </Pressable>
            ))
          )}
        </View>
      ))}
    </Modal>
  );
}

/** サーバーが補完に対応していれば、候補を出す */
function ArgInput({ providerId, prompt, arg, args, onChange }: { providerId: string; prompt: string; arg: string; args: Record<string, string>; onChange(v: string): void }) {
  const t = useTheme();
  const { api } = useClient();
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [providerId, prompt, arg, value]);
  const shown = options.filter((o) => o !== value).slice(0, 8);
  return (
    <View style={{ gap: 4 }}>
      <Input value={value} onChangeText={onChange} autoCapitalize="none" />
      {shown.length > 0 && (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {shown.map((o) => (
            <Pressable key={o} onPress={() => onChange(o)} style={{ borderRadius: 12, paddingHorizontal: 10, paddingVertical: 4, backgroundColor: t.surface }}>
              <Text style={{ fontSize: 12, color: t.text }}>{o}</Text>
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}
