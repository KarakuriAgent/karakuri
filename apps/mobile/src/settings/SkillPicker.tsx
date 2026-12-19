// Web の settings/SkillPicker.tsx を移したもの
import { useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { useApp } from "@karakuri/client/react";
import { Checkbox, Input } from "../ui/kit";
import { useTheme } from "../ui/theme";
import { useOpenSettings } from "./nav";

/** 絞り込みの欄を出す数 */
const MANY = 8;

/** Bot に持たせるスキルを 1 つずつ選ぶ */
export function SkillPicker({ value, onChange, canRun }: { value: string[]; onChange(v: string[]): void; /** コマンド実行を選んでいるか */ canRun: boolean }) {
  const openSettings = useOpenSettings();
  const { skills } = useApp();
  const t = useTheme();
  const [query, setQuery] = useState("");
  // チェックするたびに並びが動かないよう、開いたときに選んでいたものだけを上に出す
  const [first] = useState(value);
  const [missing] = useState(() => value.filter((n) => !skills.some((s) => s.name === n)));
  const chosen = skills.filter((s) => value.includes(s.name) && !s.error);
  const q = query.trim().toLowerCase();
  const shown = skills
    .filter((s) => !q || `${s.name} ${s.description}`.toLowerCase().includes(q))
    .sort((a, b) => Number(first.includes(b.name)) - Number(first.includes(a.name)));
  const set = (name: string, on: boolean) => onChange(on ? [...value, name] : value.filter((n) => n !== name));
  // 説明などは、チェックの四角（16）と間（8）の分だけ下げる（Web の pl-6）
  const note = (color: string) => ({ paddingLeft: 24, fontSize: 12, lineHeight: 16, color });

  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
        <Text style={{ fontSize: 13, lineHeight: 19, fontWeight: "500", color: t.label }}>スキル</Text>
        {chosen.length > 0 && (
          <Text style={{ fontSize: 12, lineHeight: 16, color: t.subtle }}>
            {chosen.length} 個 · 説明に約 {chosen.reduce((n, s) => n + s.tokens, 0).toLocaleString()} トークン
          </Text>
        )}
      </View>
      {skills.length === 0 && !missing.length ? (
        <View style={{ borderWidth: 1, borderStyle: "dashed", borderColor: t.border, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10 }}>
          <Text style={{ fontSize: 14, lineHeight: 20, color: t.subtle }}>
            まだありません。
            <Text style={{ color: t.link }} onPress={() => openSettings("/settings/skills")}>
              設定の「スキル」
            </Text>
            から追加できます。
          </Text>
        </View>
      ) : (
        <View style={{ borderWidth: 1, borderColor: t.cardBorder, borderRadius: 8 }}>
          {skills.length >= MANY && (
            <View style={{ borderBottomWidth: 1, borderColor: t.cardBorder, padding: 8 }}>
              <Input value={query} onChangeText={setQuery} placeholder="名前や説明で絞り込む" accessibilityLabel="スキルを絞り込む" />
            </View>
          )}
          {/* max-h-72 で、中だけ流す */}
          <ScrollView style={{ maxHeight: 288 }} contentContainerStyle={{ gap: 8, paddingHorizontal: 12, paddingVertical: 10 }} nestedScrollEnabled keyboardShouldPersistTaps="handled">
            {missing.map((n) => (
              <View key={`missing-${n}`}>
                <Checkbox label={n} checked={value.includes(n)} onChange={(on) => set(n, on)} />
                <Text style={note(t.tones.amber.fg)}>見つかりません</Text>
              </View>
            ))}
            {shown.map((s, i) => (
              <View key={`${s.name}-${i}`}>
                <Checkbox label={s.name} checked={value.includes(s.name)} disabled={!!s.error && !value.includes(s.name)} onChange={(on) => set(s.name, on)} />
                {s.error ? (
                  <Text style={note(t.tones.amber.fg)}>使えません：{s.error}</Text>
                ) : (
                  <Text numberOfLines={2} style={note(t.subtle)}>
                    {s.description}
                  </Text>
                )}
                {s.scripts && !canRun && value.includes(s.name) && <Text style={note(t.tones.amber.fg)}>「コマンドの実行」を選んでいないので、付属のスクリプトは動きません</Text>}
              </View>
            ))}
            {shown.length === 0 && q && <Text style={{ fontSize: 14, lineHeight: 20, color: t.subtle }}>当てはまるものがありません</Text>}
          </ScrollView>
        </View>
      )}
    </View>
  );
}
