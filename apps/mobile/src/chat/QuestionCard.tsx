// 道具の途中で届いた質問。答えは、聞いたサーバーにだけ渡る
import { useState } from "react";
import { Image, Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { ExternalLink } from "lucide-react-native";
import { ApiError, boldParts, quickChoice, reveal, toLocalDateTime, type QuestionField, type ToolQuestion } from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { Button, Checkbox, Input, mono, Select } from "../ui/kit";
import { Spinner, useLook } from "./look";

type Value = string | string[];

function initial(f: QuestionField): Value {
  if (f.type === "multi") return f.default ?? [];
  if (f.default === undefined) return "";
  return f.type === "text" && f.format === "date-time" ? toLocalDateTime(f.default) : String(f.default);
}

/** 空のものは送らない */
function toAnswer(f: QuestionField, v: Value): unknown {
  if (Array.isArray(v)) return v.length || f.required ? v : undefined;
  if (v === "") return undefined;
  if (f.type === "number") return Number(v);
  if (f.type === "boolean") return v === "true";
  return f.type === "text" && f.format === "date-time" ? new Date(v).toISOString() : v;
}

const KEYBOARDS = { email: "email-address", uri: "url" } as const;

function FieldInput({ field: f, value, onChange }: { field: QuestionField; value: Value; onChange(v: Value): void }) {
  const l = useLook();
  const title = (
    <Text style={{ fontSize: 13, lineHeight: 20, fontWeight: "500", color: l.text }}>
      {f.label}
      {f.required ? <Text style={{ fontSize: 12, fontWeight: "400", color: l.muted }}>{"  "}必須</Text> : null}
    </Text>
  );
  const hint = f.description ? <Text style={[s.xs, { color: l.muted }]}>{f.description}</Text> : null;
  if (f.type === "multi") {
    const cur = value as string[];
    return (
      <View style={{ gap: 6 }}>
        {title}
        {hint}
        {f.options.map((o) => (
          <Checkbox key={o.value} label={o.label} checked={cur.includes(o.value)} onChange={(on) => onChange(on ? [...cur, o.value] : cur.filter((x) => x !== o.value))} />
        ))}
      </View>
    );
  }
  const options = f.type === "select" ? f.options : f.type === "boolean" ? [{ value: "true", label: "はい" }, { value: "false", label: "いいえ" }] : undefined;
  return (
    <View style={{ gap: 6 }}>
      {title}
      {hint}
      {options ? (
        <Select value={(value as string) || undefined} options={options} onChange={onChange} title={f.label} />
      ) : (
        <Input
          value={value as string}
          onChangeText={onChange}
          keyboardType={f.type === "number" ? "numeric" : f.type === "text" && (f.format === "email" || f.format === "uri") ? KEYBOARDS[f.format] : "default"}
          placeholder={f.type === "text" && f.format === "date-time" ? "2026-12-31T09:00" : f.type === "text" && f.format === "date" ? "2026-12-31" : undefined}
          maxLength={f.type === "text" ? f.maxLength : undefined}
          autoCapitalize="none"
          autoCorrect={false}
        />
      )}
    </View>
  );
}

/** 行き先が分かるように、ホスト名を大きく出す */
const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return (/^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i.exec(url)?.[1] ?? url).split("@").pop()!.toLowerCase();
  }
};

/** 道具の途中で届いた質問。枠は置き場所の側で付ける（Web と同じ） */
export function QuestionCard({ question: q }: { question: ToolQuestion }) {
  const l = useLook();
  const { api } = useClient();
  const { report, toast, reloadQuestions } = useApp();
  const r = q.request;
  const fields = r.type === "form" ? r.fields : [];
  const [values, setValues] = useState<Value[]>(() => fields.map(initial));
  const [opened, setOpened] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const choice = quickChoice(r);

  const answer = async (action: "accept" | "decline", picked?: string) => {
    setBusy(picked ?? action);
    try {
      const entries = fields.map((f, i) => [f.name, toAnswer(f, values[i]!)] as const).filter(([, v]) => v !== undefined);
      await api.answerQuestion(q.id, action, action === "accept" && r.type === "form" ? (choice && picked !== undefined ? { [choice.name]: picked } : Object.fromEntries(entries)) : undefined);
    } catch (e) {
      setBusy(null);
      if (!(e instanceof ApiError && e.status === 409)) return report(e);
      toast(e.message);
    }
    await reloadQuestions().catch(report);
  };

  return (
    <View style={{ gap: 12 }}>
      <View style={[s.box, { backgroundColor: l.amberBox }]}>
        <Text style={[s.sm, { color: l.amberText, fontWeight: "500" }]}>{r.type === "model" ? `「${q.from}」が、この Bot の AI モデルを使おうとしています` : `「${q.from}」が確認しています`}</Text>
        {r.type !== "model" && (
          <Text selectable style={[s.sm, { color: l.text }]}>
            {boldParts(r.message).map((x, i) => (x.bold ? <Text key={i} style={{ fontWeight: "700" }}>{x.text}</Text> : x.text))}
          </Text>
        )}
        <Text style={[s.xs, { color: l.muted }]}>
          {r.type === "model"
            ? "下の文章がモデルに送られ、答えがこのサーバーに渡ります。会話の内容は渡りません"
            : r.type === "url"
              ? "外のページで操作します。行き先を確かめてから開き、終わったらここに戻ってください"
              : choice
                ? "選んだ答えはこのサーバーに渡し、会話にも残ります"
                : "答えはこのサーバーに渡します。質問と、選択肢から選んだ答えは会話に残り、入力した内容は残しません（サーバーが結果に含めた分は残ります）。パスワードや鍵は入力しないでください"}
        </Text>
      </View>
      {choice ? (
        <View style={{ gap: 8 }}>
          <Text style={[s.sm, { color: l.text, fontWeight: "500" }]}>{reveal(choice.label)}</Text>
          {choice.description ? <Text style={[s.xs, { color: l.muted }]}>{choice.description}</Text> : null}
          {choice.options.map((o) => (
            <Pressable
              key={o.value}
              accessibilityRole="button"
              disabled={!!busy}
              onPress={() => void answer("accept", o.value)}
              style={({ pressed }) => [s.choice, { borderColor: l.line, opacity: busy ? 0.5 : pressed ? 0.7 : 1 }]}
            >
              {busy === o.value ? <Spinner size={14} color={l.sub} /> : null}
              <Text style={{ flexShrink: 1, fontSize: 14, lineHeight: 20, fontWeight: "500", textAlign: "center", color: l.text }}>{reveal(o.label)}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      {!choice && fields.map((f, i) => (
        <FieldInput key={f.name} field={f} value={values[i]!} onChange={(v) => setValues((cur) => cur.map((x, j) => (j === i ? v : x)))} />
      ))}
      {r.type === "url" && (
        <View style={{ gap: 4 }}>
          <Text style={[s.xs, { color: l.muted }]}>開くページ</Text>
          <Text selectable style={{ color: l.text, fontSize: 16, lineHeight: 24, fontWeight: "600" }}>
            {hostOf(r.url)}
          </Text>
          <Text selectable style={[s.mono, { color: l.muted }]}>
            {reveal(r.url)}
          </Text>
        </View>
      )}
      {r.type === "model" && (
        <View style={{ gap: 8 }}>
          {[r.system && (["指示", r.system] as const), ["文章", r.text] as const].map(
            (x) =>
              x && (
                <View key={x[0]}>
                  <Text style={[s.xs, { color: l.muted, marginBottom: 4 }]}>{x[0]}</Text>
                  <ScrollView style={[s.pre, { backgroundColor: l.pre }]} contentContainerStyle={{ padding: 12 }} nestedScrollEnabled>
                    <Text selectable style={[s.mono, { color: l.text }]}>
                      {reveal(x[1])}
                    </Text>
                  </ScrollView>
                </View>
              ),
          )}
          {r.images?.map((img, i) => <Image key={i} source={{ uri: `data:${img.mimeType};base64,${img.data}` }} style={s.image} resizeMode="contain" />)}
        </View>
      )}
      <View style={s.row}>
        <Button size="sm" loading={busy === "decline"} disabled={!!busy} onPress={() => void answer("decline")}>
          {r.type === "model" ? "使わせない" : "答えない"}
        </Button>
        {r.type === "url" && (
          <Button
            size="sm"
            variant={opened ? "secondary" : "primary"}
            icon={ExternalLink}
            onPress={() => {
              setOpened(true);
              void Linking.openURL(r.url);
            }}
          >
            ページを開く
          </Button>
        )}
        {!choice && <Button size="sm" variant={r.type === "url" && !opened ? "secondary" : "primary"} loading={busy === "accept"} disabled={!!busy || (r.type === "url" && !opened)} onPress={() => void answer("accept")}>
          {r.type === "form" ? "送る" : r.type === "url" ? "終わったので続ける" : "使わせる"}
        </Button>}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  box: { borderRadius: 8, padding: 12, gap: 6 },
  // 指で押しやすい高さにする
  choice: { minHeight: 44, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8 },
  xs: { fontSize: 12, lineHeight: 16 },
  sm: { fontSize: 13, lineHeight: 20 },
  pre: { borderRadius: 8, maxHeight: 320, flexGrow: 0 },
  mono: { fontFamily: mono, fontSize: 12, lineHeight: 16 },
  image: { width: "100%", aspectRatio: 1, maxHeight: 320, borderRadius: 8 },
});
