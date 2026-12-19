// Web の settings/PolicyEditor.tsx を移したもの
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { Plus, SlidersHorizontal, X } from "lucide-react-native";
import type { ToolAction, ToolPolicy, ToolProviderView } from "@karakuri/client";
import { ACTION_LABEL, describeRule } from "@karakuri/client";
import { confirmAsk, Hint, Input, mono, Select, Textarea } from "../ui/kit";
import { useTheme } from "../ui/theme";

type Tool = ToolProviderView["tools"][number];
const ACTIONS = Object.keys(ACTION_LABEL) as ToolAction[];
const actionOptions = ACTIONS.map((a) => ({ value: a, label: ACTION_LABEL[a] }));

/** 青い文字のボタン（Web の text-blue-600 の button） */
function LinkButton({ onPress, children, color, icon: Icon }: { onPress(): void; children: string; color?: string; icon?: typeof Plus }) {
  const t = useTheme();
  const c = color ?? t.link;
  return (
    <Pressable onPress={onPress} hitSlop={6} style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingVertical: 4 }}>
      {Icon ? <Icon size={14} color={c} /> : null}
      <Text style={{ fontSize: 12, lineHeight: 16, color: c }}>{children}</Text>
    </Pressable>
  );
}

/** 道具 1 つの「許可・自動・承認・禁止」と、引数の条件 */
export function PolicyEditor({ tool, value, inherit, locked, onChange }: { tool: Tool; value?: ToolPolicy; /** 決めないときの扱い */ inherit: string; /** 変えられない理由 */ locked?: string; onChange(v: ToolPolicy | undefined): void }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const args = Object.keys((tool.inputSchema.properties as Record<string, unknown> | undefined) ?? {});
  if (locked) return <Text style={{ fontSize: 12, lineHeight: 16, color: t.danger }}>{locked}</Text>;

  const rules = value?.rules ?? [];
  const setRule = (i: number, r: ToolPolicy["rules"][number] | undefined) => value && onChange({ ...value, rules: rules.flatMap((x, j) => (j !== i ? [x] : r ? [r] : [])) });
  const add = () => {
    if (!value) return;
    onChange({ ...value, rules: [...rules, { when: [{ arg: args[0] ?? "", op: "is", values: [] }], action: "deny" }] });
    setOpen(true);
  };

  return (
    <View style={{ gap: 8 }}>
      <View style={{ gap: 4 }}>
        <Select<ToolAction | "">
          title={`${tool.label ?? tool.name} の扱い`}
          style={{ height: 32 }}
          value={value?.action ?? ""}
          options={[{ value: "", label: inherit }, ...actionOptions]}
          onChange={async (action) => {
            if (!action && rules.length && !(await confirmAsk("条件も消えます。よろしいですか？"))) return;
            onChange(action ? { action, rules } : undefined);
          }}
        />
        {value && (
          <LinkButton icon={SlidersHorizontal} onPress={() => (rules.length ? setOpen(!open) : add())}>
            {rules.length ? `条件 ${rules.length} 個` : "条件を追加"}
          </LinkButton>
        )}
      </View>
      {!open &&
        rules.map((r, i) => (
          <Hint key={i} small>
            {describeRule(r)}
          </Hint>
        ))}
      {open && value && (
        <View style={{ gap: 8 }}>
          {rules.map((r, i) => (
            <View key={i} style={{ gap: 8, borderRadius: 8, backgroundColor: t.secondaryHover, padding: 10 }}>
              {r.when.map((c, k) => {
                const set = (patch: Partial<typeof c> | null) => setRule(i, { ...r, when: r.when.flatMap((x, j) => (j !== k ? [x] : patch ? [{ ...x, ...patch }] : [])) });
                return (
                  <View key={k} style={{ gap: 6 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      {k > 0 && <Hint small>かつ</Hint>}
                      <Input
                        style={{ flex: 1, height: 32, fontFamily: mono, fontSize: 13 }}
                        autoCapitalize="none"
                        autoCorrect={false}
                        value={c.arg}
                        onChangeText={(v) => set({ arg: v })}
                        placeholder="引数の名前"
                        accessibilityLabel="引数の名前"
                      />
                      {r.when.length > 1 && (
                        <Pressable hitSlop={8} onPress={() => set(null)} accessibilityLabel="この条件を外す" style={{ padding: 4 }}>
                          <X size={16} color={t.muted} />
                        </Pressable>
                      )}
                    </View>
                    {/* Web の datalist の代わりに、引数の名前を押して入れられるようにする */}
                    {args.length > 0 && !args.includes(c.arg) && (
                      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                        {args.map((a) => (
                          <Pressable key={a} onPress={() => set({ arg: a })} style={{ borderRadius: 6, backgroundColor: t.surface2, paddingHorizontal: 6, paddingVertical: 2 }}>
                            <Text style={{ fontFamily: mono, fontSize: 12, color: t.text }}>{a}</Text>
                          </Pressable>
                        ))}
                      </View>
                    )}
                    <Select<typeof c.op>
                      title="比べ方"
                      style={{ height: 32 }}
                      value={c.op}
                      options={[
                        { value: "is", label: "が次のどれか" },
                        { value: "like", label: "が次の形（* は何でも）" },
                      ]}
                      onChange={(op) => set({ op })}
                    />
                    <Textarea
                      style={{ fontFamily: mono, fontSize: 13, paddingVertical: 4, minHeight: Math.min(5, Math.max(1, c.values.length)) * 24 + 10 }}
                      rows={Math.min(5, Math.max(1, c.values.length))}
                      autoCapitalize="none"
                      autoCorrect={false}
                      value={c.values.join("\n")}
                      onChangeText={(v) => set({ values: v === "" ? [] : v.split("\n") })}
                      placeholder={c.op === "like" ? "lock.*（1 行に 1 つ）" : "lock（1 行に 1 つ）"}
                      accessibilityLabel="値"
                    />
                  </View>
                );
              })}
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Text style={{ fontSize: 13, lineHeight: 19, color: t.text }}>なら</Text>
                <Select<ToolAction> size="sm" title="当てはまるときの扱い" style={{ flex: 1, alignSelf: "auto" }} value={r.action} options={actionOptions} onChange={(action) => setRule(i, { ...r, action })} />
                <LinkButton onPress={() => setRule(i, { ...r, when: [...r.when, { arg: "", op: "is", values: [] }] })}>かつ…</LinkButton>
                <LinkButton color={t.danger} onPress={() => setRule(i, undefined)}>
                  削除
                </LinkButton>
              </View>
            </View>
          ))}
          <LinkButton icon={Plus} onPress={add}>
            条件を追加
          </LinkButton>
          {tool.name === "run_command" && (
            <Text style={{ fontSize: 12, lineHeight: 16, color: t.tones.amber.fg }}>
              コマンドは、ここの条件で許可しないでください（「ls *」は「ls; rm -rf .」にも当てはまります）。下の「コマンドの設定」なら、1 つずつに分けて確かめます。
            </Text>
          )}
          <Hint small>いくつも当てはまるときは、一番厳しいものになります。引数が省略されて判断できないときも、厳しい方になります。</Hint>
        </View>
      )}
    </View>
  );
}
