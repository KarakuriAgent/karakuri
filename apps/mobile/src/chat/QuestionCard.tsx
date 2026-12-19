// 道具の途中で届いた質問。答えは、聞いたサーバーにだけ渡る
import { useState } from "react";
import { Linking, Pressable, StyleSheet, Switch, Text, View } from "react-native";
import { ApiError, reveal, type QuestionField, type ToolQuestion } from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { Button, Field, Muted } from "../ui/parts";
import { useTheme } from "../ui/theme";

type Value = string | string[];

function initial(f: QuestionField): Value {
  if (f.type === "multi") return f.default ?? [];
  return f.default === undefined ? "" : String(f.default);
}

/** 空のものは送らない */
function toAnswer(f: QuestionField, v: Value): unknown {
  if (Array.isArray(v)) return v.length || f.required ? v : undefined;
  if (v === "") return undefined;
  if (f.type === "number") return Number(v);
  if (f.type === "boolean") return v === "true";
  return f.type === "text" && f.format === "date-time" ? new Date(v).toISOString() : v;
}

function Choice({ label, on, onPress }: { label: string; on: boolean; onPress(): void }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} style={s.choice}>
      <Text style={{ color: t.text }}>{on ? "◉" : "○"}</Text>
      <Text style={{ color: t.text, flex: 1 }}>{label}</Text>
    </Pressable>
  );
}

function FieldInput({ field: f, value, onChange }: { field: QuestionField; value: Value; onChange(v: Value): void }) {
  const t = useTheme();
  const title = (
    <Text style={{ color: t.text, fontWeight: "600" }}>
      {f.label}
      {f.required ? " *" : ""}
    </Text>
  );
  const hint = f.description ? <Muted>{f.description}</Muted> : null;
  if (f.type === "multi") {
    const cur = value as string[];
    return (
      <View style={{ gap: 4 }}>
        {title}
        {hint}
        {f.options.map((o) => (
          <Choice key={o.value} label={o.label} on={cur.includes(o.value)} onPress={() => onChange(cur.includes(o.value) ? cur.filter((x) => x !== o.value) : [...cur, o.value])} />
        ))}
      </View>
    );
  }
  if (f.type === "select") {
    return (
      <View style={{ gap: 4 }}>
        {title}
        {hint}
        {f.options.map((o) => (
          <Choice key={o.value} label={o.label} on={value === o.value} onPress={() => onChange(o.value)} />
        ))}
      </View>
    );
  }
  if (f.type === "boolean") {
    return (
      <View style={[s.choice, { alignItems: "center" }]}>
        <View style={{ flex: 1, gap: 2 }}>
          {title}
          {hint}
        </View>
        <Switch value={value === "true"} onValueChange={(on) => onChange(on ? "true" : "false")} />
      </View>
    );
  }
  return (
    <View style={{ gap: 4 }}>
      {title}
      {hint}
      <Field
        value={value as string}
        onChangeText={onChange}
        keyboardType={f.type === "number" ? "numeric" : f.type === "text" && f.format === "email" ? "email-address" : f.type === "text" && f.format === "uri" ? "url" : "default"}
        placeholder={f.type === "text" && f.format === "date-time" ? "2026-12-31T09:00" : f.type === "text" && f.format === "date" ? "2026-12-31" : undefined}
        autoCapitalize="none"
        autoCorrect={false}
      />
    </View>
  );
}

export function QuestionCard({ question: q }: { question: ToolQuestion }) {
  const t = useTheme();
  const { api } = useClient();
  const { report, toast, reloadQuestions } = useApp();
  const r = q.request;
  const fields = r.type === "form" ? r.fields : [];
  const [values, setValues] = useState<Value[]>(() => fields.map(initial));
  const [opened, setOpened] = useState(false);
  const [busy, setBusy] = useState<"accept" | "decline" | null>(null);

  const answer = async (action: "accept" | "decline") => {
    setBusy(action);
    try {
      const entries = fields.map((f, i) => [f.name, toAnswer(f, values[i]!)] as const).filter(([, v]) => v !== undefined);
      await api.answerQuestion(q.id, action, action === "accept" && r.type === "form" ? Object.fromEntries(entries) : undefined);
    } catch (e) {
      setBusy(null);
      if (!(e instanceof ApiError && e.status === 409)) return report(e);
      toast(e.message);
    }
    await reloadQuestions().catch(report);
  };

  return (
    <View style={[s.card, { borderColor: t.warn }]}>
      <Text style={{ color: t.text, fontWeight: "600" }}>{q.from} が答えを待っています</Text>
      {r.type !== "model" && <Text style={{ color: t.text }}>{reveal(r.message)}</Text>}
      <Muted>
        {r.type === "model"
          ? "下の文章がモデルに送られ、答えがこのサーバーに渡ります。会話の内容は渡りません"
          : r.type === "url"
            ? "外のページで操作します。行き先を確かめてから開き、終わったらここに戻ってください"
            : "答えはこのサーバーに渡し、karakuri には保存しません。パスワードや鍵は入力しないでください"}
      </Muted>
      {fields.map((f, i) => (
        <FieldInput key={f.name} field={f} value={values[i]!} onChange={(v) => setValues((cur) => cur.map((x, j) => (j === i ? v : x)))} />
      ))}
      {r.type === "url" && <Muted>{reveal(r.url)}</Muted>}
      {r.type === "model" && (
        <View style={[s.box, { backgroundColor: t.code }]}>
          {r.system ? <Text style={{ color: t.muted }}>指示：{reveal(r.system)}</Text> : null}
          <Text style={{ color: t.text }}>{reveal(r.text)}</Text>
        </View>
      )}
      <View style={s.row}>
        <Button small title="断る" loading={busy === "decline"} disabled={!!busy} onPress={() => void answer("decline")} />
        {r.type === "url" && (
          <Button
            small
            title="ページを開く"
            onPress={() => {
              setOpened(true);
              void Linking.openURL(r.url);
            }}
          />
        )}
        <Button
          small
          variant="primary"
          title={r.type === "form" ? "送る" : r.type === "url" ? "終わったので続ける" : "使わせる"}
          loading={busy === "accept"}
          disabled={!!busy || (r.type === "url" && !opened)}
          onPress={() => void answer("accept")}
        />
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 12, padding: 12, gap: 10 },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  choice: { flexDirection: "row", gap: 8, paddingVertical: 4 },
  box: { borderRadius: 8, padding: 10, gap: 6 },
});
