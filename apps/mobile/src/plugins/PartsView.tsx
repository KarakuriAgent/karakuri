// 部品で作るプラグインの画面を、アプリの部品で描く（Web の components/PartsView.tsx と同じ並び）
import { useState } from "react";
import { ActivityIndicator, Image, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ChevronRight } from "lucide-react-native";
import { fieldVisible, formInitialValues, formMissing, formSubmitValues, isSafeImageUrl, type UiActionRequest, type UiBlock, type UiField, type UiPage } from "@karakuri/client";
import { usePartsPage } from "@karakuri/client/react";
import { Markdown } from "../ui/Markdown";
import { Badge, Button, Card, Checkbox, confirmAsk, Field, Hint, Input, ListInput, mono, Select, Textarea, Txt } from "../ui/kit";
import { useTheme } from "../ui/theme";

type Act = (req: UiActionRequest) => Promise<boolean>;

export function PartsView({ pluginId, pageId }: { pluginId: string; pageId: string }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { page, error, busy, act, reload } = usePartsPage(pluginId, pageId);
  const [pulling, setPulling] = useState(false);
  if (!page) {
    return (
      <View style={s.center}>
        {error ? (
          <View style={{ alignItems: "center", gap: 12 }}>
            <Txt style={{ color: t.danger, textAlign: "center" }}>{error}</Txt>
            <Button size="sm" onPress={() => void reload()}>
              読み直す
            </Button>
          </View>
        ) : (
          <ActivityIndicator color={t.subtle} />
        )}
      </View>
    );
  }
  return (
    <ScrollView
      contentContainerStyle={[s.body, { paddingBottom: insets.bottom + 20 }]}
      keyboardShouldPersistTaps="handled"
      refreshControl={
        <RefreshControl
          refreshing={pulling}
          onRefresh={() => {
            setPulling(true);
            void reload().finally(() => setPulling(false));
          }}
        />
      }
    >
      {page.title ? <Text style={[s.title, { color: t.text }]}>{page.title}</Text> : null}
      {error ? <Text style={[s.error, { backgroundColor: t.dangerHover, color: t.tones.red.fg }]}>{error}</Text> : null}
      <Blocks blocks={page.blocks} act={act} busy={busy} />
    </ScrollView>
  );
}

/** 道具の結果のカードの中に出す。押す部品（ボタン・フォーム）は出さず、切り替えは見るだけ */
export function PartsBlocks({ page }: { page: UiPage }) {
  const t = useTheme();
  return (
    <View style={{ gap: 12 }}>
      {page.title ? <Text style={[s.small, { color: t.text }]}>{page.title}</Text> : null}
      <Blocks blocks={page.blocks} busy={false} />
    </View>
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
  const t = useTheme();
  switch (b.type) {
    case "text":
      return b.style === "title" ? <Txt style={{ fontSize: 16, lineHeight: 24, fontWeight: "600" }}>{b.text}</Txt> : b.style === "muted" ? <Hint>{b.text}</Hint> : <Txt>{b.text}</Txt>;
    case "markdown":
      return <Markdown text={b.text} />;
    case "image":
      return isSafeImageUrl(b.url) ? <PartsImage url={b.url} alt={b.alt} /> : null;
    case "card":
      return (
        <Card padding={16} style={{ gap: 12 }}>
          {b.title ? <Text style={[s.small, { color: t.text }]}>{b.title}</Text> : null}
          <Blocks blocks={b.blocks} act={act} busy={busy} />
        </Card>
      );
    case "list":
      return (
        <View style={[s.box, { borderColor: t.cardBorder }]}>
          {b.items.map((it, i) => (
            <Pressable
              key={i}
              disabled={!it.action || !act || busy}
              onPress={() => it.action && void act?.({ action: it.action })}
              style={({ pressed }) => [
                s.row,
                i > 0 && { borderTopWidth: 1, borderColor: t.cardBorder },
                pressed && it.action && act ? { backgroundColor: t.secondaryHover } : null,
                busy && it.action && act ? { opacity: 0.6 } : null,
              ]}
            >
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={{ fontSize: 14, lineHeight: 20, fontWeight: "500", color: t.text }}>
                  {it.title}
                </Text>
                {it.subtitle ? (
                  <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 16, color: t.subtle }}>
                    {it.subtitle}
                  </Text>
                ) : null}
              </View>
              {it.badge ? <Badge tone={it.badge.tone}>{it.badge.text}</Badge> : null}
              {it.action && act ? <ChevronRight size={16} color="#a1a1aa" /> : null}
            </Pressable>
          ))}
        </View>
      );
    case "table":
      return (
        <ScrollView horizontal style={[s.box, { borderColor: t.cardBorder }]}>
          <View>
            <View style={[s.tr, { backgroundColor: t.nav }]}>
              {b.columns.map((c, i) => (
                <Text key={i} style={[s.td, { fontSize: 12, lineHeight: 16, fontWeight: "500", color: t.subtle }]}>
                  {c}
                </Text>
              ))}
            </View>
            {b.rows.map((r, i) => (
              <View key={i} style={[s.tr, { borderTopWidth: 1, borderColor: t.cardBorder }]}>
                {r.map((c, j) => (
                  <Text key={j} style={[s.td, { fontSize: 14, lineHeight: 20, color: t.text }]}>
                    {c}
                  </Text>
                ))}
              </View>
            ))}
          </View>
        </ScrollView>
      );
    case "stats": {
      // grid-cols-2 gap-2。奇数のときも、最後の 1 つは半分の幅
      const pairs: (typeof b.items)[] = [];
      for (let i = 0; i < b.items.length; i += 2) pairs.push(b.items.slice(i, i + 2));
      return (
        <View style={{ gap: 8 }}>
          {pairs.map((pair, i) => (
            <View key={i} style={{ flexDirection: "row", gap: 8 }}>
              {pair.map((it, j) => (
                <Card key={j} padding={0} style={s.stat}>
                  <Hint small>{it.label}</Hint>
                  <Text numberOfLines={1} style={{ marginTop: 2, fontSize: 18, lineHeight: 28, fontWeight: "600", color: t.text }}>
                    {it.value}
                  </Text>
                </Card>
              ))}
              {pair.length === 1 ? <View style={{ flex: 1 }} /> : null}
            </View>
          ))}
        </View>
      );
    }
    case "buttons":
      if (!act) return null;
      return (
        <View style={s.buttons}>
          {b.buttons.map((btn, i) => (
            <Button
              key={i}
              size="sm"
              variant={btn.style === "primary" ? "primary" : btn.style === "danger" ? "danger" : "secondary"}
              disabled={busy}
              onPress={async () => {
                if (btn.confirm && !(await confirmAsk(btn.confirm, { destructive: btn.style === "danger" }))) return;
                void act({ action: btn.action });
              }}
            >
              {btn.label}
            </Button>
          ))}
        </View>
      );
    case "form":
      if (!act) return null;
      // 画面が作り直されたら、入力も最初の値に戻す
      return <PartsForm key={`${b.id}:${JSON.stringify(b.values ?? {})}`} block={b} act={act} busy={busy} />;
    case "toggle":
      return <Checkbox label={b.label} checked={b.value} disabled={busy || !act} onChange={(v) => void act?.({ action: b.action, value: v })} />;
    case "divider":
      return <View style={{ height: 1, backgroundColor: t.cardBorder }} />;
    default:
      return null;
  }
}

/** 幅いっぱいに、元の縦横比で出す */
function PartsImage({ url, alt }: { url: string; alt?: string }) {
  const [ratio, setRatio] = useState(16 / 9);
  return (
    <Image
      source={{ uri: url }}
      accessibilityLabel={alt}
      resizeMode="contain"
      onLoad={(e) => {
        const { width, height } = e.nativeEvent.source;
        if (width && height) setRatio(width / height);
      }}
      style={{ width: "100%", aspectRatio: ratio, maxHeight: 384, borderRadius: 8 }}
    />
  );
}

function PartsForm({ block: b, act, busy }: { block: Extract<UiBlock, { type: "form" }>; act: Act; busy: boolean }) {
  const t = useTheme();
  const [values, setValues] = useState(() => formInitialValues(b.fields, b.values));
  const set = (name: string, v: unknown) => setValues((cur) => ({ ...cur, [name]: v }));
  return (
    <View style={[s.form, { backgroundColor: t.formBg }]}>
      {b.fields
        .filter((f) => fieldVisible(f, values))
        .map((f) => (
          <FormField key={f.name} field={f} value={values[f.name]} onChange={(v) => set(f.name, v)} disabled={busy} />
        ))}
      <View style={{ alignItems: "flex-end" }}>
        <Button variant="primary" size="sm" disabled={busy || formMissing(b.fields, values)} onPress={() => void act({ action: b.submit.action, values: formSubmitValues(b.fields, values) })}>
          {b.submit.label}
        </Button>
      </View>
    </View>
  );
}

function FormField({ field: f, value, onChange, disabled }: { field: UiField; value: unknown; onChange(v: unknown): void; disabled: boolean }) {
  if (f.type === "boolean") {
    return (
      <View style={{ gap: 4 }}>
        <Checkbox label={<Txt style={{ fontWeight: "500" }}>{f.label}</Txt>} checked={Boolean(value)} onChange={onChange} disabled={disabled} />
        {f.hint ? <Hint small style={{ paddingLeft: 24 }}>{f.hint}</Hint> : null}
      </View>
    );
  }
  const placeholder = f.required ? "必須" : "";
  return (
    <Field label={f.label} hint={f.hint}>
      {f.type === "select" ? (
        <Select value={value === undefined ? undefined : String(value)} options={f.options ?? []} onChange={onChange} disabled={disabled} title={f.label} />
      ) : f.type === "list" ? (
        <ListInput value={value} onChange={onChange} placeholder={placeholder} editable={!disabled} />
      ) : f.type === "secret" && f.multiline ? (
        <Textarea rows={3} autoCapitalize="none" autoCorrect={false} style={{ fontFamily: mono }} value={String(value ?? "")} onChangeText={onChange} placeholder={placeholder} editable={!disabled} />
      ) : (
        <Input
          autoCapitalize={f.type === "text" ? "sentences" : "none"}
          autoCorrect={f.type === "text"}
          secureTextEntry={f.type === "secret"}
          keyboardType={f.type === "number" ? "numeric" : f.type === "url" ? "url" : "default"}
          value={value === undefined || value === null ? "" : String(value)}
          onChangeText={(raw) => onChange(f.type === "number" ? (raw.trim() === "" ? undefined : Number(raw)) : raw)}
          placeholder={placeholder}
          editable={!disabled}
        />
      )}
    </Field>
  );
}

const s = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 32 },
  body: { paddingHorizontal: 16, paddingTop: 20, gap: 16 },
  title: { fontSize: 18, lineHeight: 28, fontWeight: "600" },
  small: { fontSize: 14, lineHeight: 20, fontWeight: "600" },
  error: { borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, fontSize: 12, lineHeight: 16, overflow: "hidden" },
  box: { borderWidth: 1, borderRadius: 12, overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 14, paddingVertical: 10 },
  tr: { flexDirection: "row" },
  td: { width: 140, paddingHorizontal: 12, paddingVertical: 8 },
  stat: { flex: 1, minWidth: 0, gap: 0, paddingHorizontal: 14, paddingVertical: 12 },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  form: { gap: 12, borderRadius: 8, padding: 14 },
});
