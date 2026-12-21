// Web の settings/CommandSettings.tsx を移したもの
import { useEffect, useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { ChevronRight, Plus, X } from "lucide-react-native";
import { DANGER_EXAMPLES, DANGER_KINDS, DANGER_LABELS, FILE_TOOL_NAMES, MIN_SECRET_CHARS, SAFE_COMMANDS } from "@karakuri/tools-command/catalog";
import { ACTION_LABEL, isOpenEnded, type CommandSettings, type ToolAction } from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { Checkbox, Field, Hint, Input, mono, Select, Textarea } from "../ui/kit";
import { useTheme } from "../ui/theme";

const ACTIONS = Object.keys(ACTION_LABEL) as ToolAction[];
const actionOptions = ACTIONS.map((a) => ({ value: a, label: ACTION_LABEL[a] }));
// Web の !h-8 !text-[13px]
const small = { height: 32, fontSize: 13 } as const;

function ActionSelect({ value, onChange, label }: { value: ToolAction; onChange(v: ToolAction): void; label: string }) {
  return <Select<ToolAction> size="sm" title={label} style={{ minWidth: 110 }} value={value} options={actionOptions} onChange={onChange} />;
}

function Caution({ children }: { children: ReactNode }) {
  const t = useTheme();
  return <Text style={{ fontSize: 12, lineHeight: 16, color: t.tones.amber.fg }}>{children}</Text>;
}

function Group({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  const t = useTheme();
  return (
    <View style={{ gap: 8 }}>
      <View>
        <Text style={{ fontSize: 13, lineHeight: 19, fontWeight: "500", color: t.label }}>{title}</Text>
        {hint && <Hint small>{hint}</Hint>}
      </View>
      {children}
    </View>
  );
}

function Add({ onPress, children }: { onPress(): void; children: string }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} hitSlop={6} style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingVertical: 4, alignSelf: "flex-start" }}>
      <Plus size={14} color={t.link} />
      <Text style={{ fontSize: 12, lineHeight: 16, color: t.link }}>{children}</Text>
    </Pressable>
  );
}

function Remove({ onPress, label }: { onPress(): void; label: string }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} hitSlop={8} accessibilityLabel={label} style={{ padding: 6 }}>
      <X size={16} color={t.subtle} />
    </Pressable>
  );
}

/** コマンドとファイルの道具の、この Bot だけの設定 */
export function CommandSettingsEditor({
  value: raw,
  onChange,
  agentId,
  secrets,
  onSecrets,
  tools,
}: {
  value: Record<string, unknown>;
  onChange(v: Record<string, unknown>): void;
  /** この Bot が選んだ道具。コマンドだけの設定は、run_command を選んだときに出す */
  tools: string[];
  agentId?: string;
  secrets: Record<string, string>;
  onSecrets(v: Record<string, string>): void;
}) {
  const { api } = useClient();
  const { report } = useApp();
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<string[]>([]);
  const s = raw as CommandSettings;
  const set = (patch: CommandSettings) => onChange({ ...s, ...patch } as Record<string, unknown>);
  const env = s.env ?? [];
  const commands = s.commands ?? [];
  const disabled = s.disabledSafe ?? [];
  const runs = tools.includes("run_command");
  const files = tools.some((n) => FILE_TOOL_NAMES.includes(n));
  const title = runs && files ? "コマンドとファイルの設定" : runs ? "コマンドの設定" : "ファイルの設定";

  useEffect(() => {
    if (open && agentId) api.agentSecrets(agentId).then((l) => setSaved(l.filter((x) => x.saved).map((x) => x.name)), report);
  }, [open, agentId, report, api]);

  const replace = <T,>(list: T[], i: number, v: T | undefined) => list.flatMap((x, j) => (j !== i ? [x] : v === undefined ? [] : [v]));

  return (
    <View style={{ borderTopWidth: 1, borderColor: t.cardBorder, paddingHorizontal: 12, paddingVertical: 10 }}>
      <Pressable onPress={() => setOpen(!open)} accessibilityState={{ expanded: open }} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <ChevronRight size={14} color={t.text} style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }} />
        <Text style={{ fontSize: 14, lineHeight: 20, fontWeight: "500", color: t.text }}>{title}</Text>
        <Text numberOfLines={1} style={{ flex: 1, fontSize: 12, lineHeight: 16, color: t.subtle }}>
          {s.workDir ?? "専用のフォルダを自動で用意します"}{runs && ` · ネット${s.network ? "につなぐ" : "なし"}`}
        </Text>
      </Pressable>
      {open && (
        <View style={{ marginTop: 12, gap: 20 }}>
          <Group title="使えるフォルダ" hint="ここに書いた場所のほかは、読むことも書くこともできません。/ か ~/ から始まる形で書きます。.env や鍵（*.pem、id_rsa など）、秘密が入っていそうなファイルは、ここに書いたフォルダの中でも読み書きできません。">
            <Field label="作業フォルダ" hint="読み書きできます。空なら ~/karakuri-work の中に自動で作ります">
              <Input style={{ fontFamily: mono }} autoCapitalize="none" autoCorrect={false} value={s.workDir ?? ""} onChangeText={(v) => set({ workDir: v })} placeholder="自動" />
            </Field>
            {/* grid gap-3（スマホの幅では 1 列） */}
            <View style={{ gap: 12 }}>
            <Field label="ほかに読み書きできるフォルダ" hint="1 行に 1 つ">
              <Textarea style={{ fontFamily: mono }} autoCapitalize="none" autoCorrect={false} rows={2} value={(s.writePaths ?? []).join("\n")} onChangeText={(v) => set({ writePaths: v.split("\n") })} />
            </Field>
            <Field label="読むだけのフォルダ" hint="1 行に 1 つ">
              <Textarea style={{ fontFamily: mono }} autoCapitalize="none" autoCorrect={false} rows={2} value={(s.readPaths ?? []).join("\n")} onChangeText={(v) => set({ readPaths: v.split("\n") })} />
            </Field>
            </View>
            {(s.writePaths ?? []).some((x) => x.trim()) && (
              <Caution>書けるフォルダのスクリプトや設定は、Bot が書き換えられます。それを自分で動かすと、制限なしで動きます。ふだん使うフォルダではなく、複製を渡すと安全です。</Caution>
            )}
          </Group>

          {runs && (
            <>
              <Group title="ネットワーク">
                <Checkbox label="コマンドからインターネットにつなぐ" checked={!!s.network} onChange={(network) => set({ network })} />
                {s.network ? (
                  <Caution>読めるファイルと渡した秘密は、どこへでも送れるようになります。この Mac の中と LAN にはつながりません。</Caution>
                ) : (
                  <Hint small>オフでも、Web 検索やページの読み取りの道具は使えます。</Hint>
                )}
              </Group>

              <Group title="環境変数" hint="名前は Bot に伝わります。秘密にすると値は暗号化して保存し、出力に出ても隠します。">
                {env.map((e, i) => (
                  <View key={i} style={{ gap: 4 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <Input
                        style={{ ...small, flex: 1, fontFamily: mono }}
                        autoCapitalize="none"
                        autoCorrect={false}
                        value={e.name}
                        onChangeText={(v) => set({ env: replace(env, i, { ...e, name: v }) })}
                        placeholder="GH_TOKEN"
                        accessibilityLabel="環境変数の名前"
                      />
                      <Remove label={`${e.name || "環境変数"} を外す`} onPress={() => set({ env: replace(env, i, undefined) })} />
                    </View>
                    <Input
                      style={{ ...small, fontFamily: mono }}
                      secureTextEntry={e.secret}
                      autoCapitalize="none"
                      autoCorrect={false}
                      autoComplete="off"
                      value={e.secret ? (secrets[e.name.trim()] ?? "") : (e.value ?? "")}
                      editable={!(e.secret && !e.name.trim())}
                      onChangeText={(v) => (e.secret ? onSecrets({ ...secrets, [e.name.trim()]: v }) : set({ env: replace(env, i, { ...e, value: v }) }))}
                      placeholder={e.secret && saved.includes(e.name.trim()) ? "保存済み（変えるときだけ入力）" : "値"}
                      accessibilityLabel={`${e.name || "環境変数"} の値`}
                    />
                    <Checkbox label="秘密" checked={e.secret} onChange={(secret) => set({ env: replace(env, i, { name: e.name, secret }) })} />
                    {e.secret && !!secrets[e.name.trim()] && secrets[e.name.trim()]!.trim().length < MIN_SECRET_CHARS && <Caution>{MIN_SECRET_CHARS} 文字より短いので、出力に出たときに隠せません</Caution>}
                  </View>
                ))}
                <Add onPress={() => set({ env: [...env, { name: "", secret: true }] })}>環境変数を追加</Add>
              </Group>

              <Group title="危険なコマンド" hint="「コマンドの実行」の扱いより厳しいときに効きます。「許可」にすると、それだけのコマンドは聞かずに実行します。">
                {DANGER_KINDS.map((k) => (
                  <View key={k} style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 14, lineHeight: 20, color: t.text }}>{DANGER_LABELS[k]}</Text>
                      <Text style={{ fontFamily: mono, fontSize: 12, lineHeight: 16, color: t.subtle }}>{DANGER_EXAMPLES[k]}</Text>
                    </View>
                    <ActionSelect label={`${DANGER_LABELS[k]} の扱い`} value={s.danger?.[k] ?? "ask"} onChange={(a) => set({ danger: { ...s.danger, [k]: a } })} />
                  </View>
                ))}
              </Group>

              <Group title="コマンドごとの扱い" hint="先頭の語で決めます。「brew install」は「brew install jq」に当てはまり、「brew list」には当てはまりません。承認のカードで登録したものも、ここに出ます。">
                {commands.map((r, i) => (
                  <View key={i} style={{ gap: 4 }}>
                    {"prefix" in r ? (
                      <Input
                        style={{ ...small, fontFamily: mono }}
                        autoCapitalize="none"
                        autoCorrect={false}
                        value={r.prefix.join(" ")}
                        onChangeText={(v) => set({ commands: replace(commands, i, { ...r, prefix: v.split(" ") }) })}
                        placeholder="docker build"
                        accessibilityLabel="コマンドの先頭"
                      />
                    ) : (
                      <View>
                        <ScrollView style={{ maxHeight: 96 }} nestedScrollEnabled>
                          <Text selectable style={{ fontFamily: mono, fontSize: 12, lineHeight: 16, color: t.text }}>
                            {r.exact}
                          </Text>
                        </ScrollView>
                        <Hint small>まったく同じもの · {r.cwd}</Hint>
                      </View>
                    )}
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <View style={{ flex: 1 }}>
                        <ActionSelect label="扱い" value={r.action} onChange={(action) => set({ commands: replace(commands, i, { ...r, action }) })} />
                      </View>
                      <Remove label="このコマンドを外す" onPress={() => set({ commands: replace(commands, i, undefined) })} />
                    </View>
                    {isOpenEnded(r) && <Caution>中でどんなコマンドでも動かせるので、許可すると、ほかの決まりがほとんど効かなくなります</Caution>}
                  </View>
                ))}
                <Add onPress={() => set({ commands: [...commands, { prefix: [""], action: "ask" }] })}>コマンドを追加</Add>
              </Group>

              <Group title="聞かずに実行するもの" hint="読むだけのコマンドです。外すと「コマンドの実行」の扱いに従います。">
                <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 16, rowGap: 6 }}>
                  {SAFE_COMMANDS.map((c) => (
                    <Checkbox
                      key={c}
                      label={<Text style={{ fontFamily: mono, fontSize: 12, lineHeight: 16, color: t.text }}>{c}</Text>}
                      checked={!disabled.includes(c)}
                      onChange={(on) => set({ disabledSafe: on ? disabled.filter((x) => x !== c) : [...disabled, c] })}
                    />
                  ))}
                </View>
              </Group>
            </>
          )}
        </View>
      )}
    </View>
  );
}
