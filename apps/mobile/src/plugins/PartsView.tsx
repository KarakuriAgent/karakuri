// 部品で作るプラグインの画面を、アプリの部品で描く（Web の components/PartsView.tsx と同じ並び）
import { createContext, useContext, useState } from "react";
import { ActivityIndicator, Image, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View, type LayoutChangeEvent, type TextStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Check, ChevronRight } from "lucide-react-native";
import { fieldVisible, formInitialValues, formMissing, formSubmitValues, isSafeImageUrl, type CardActionRequest, type MessageCard, type UiBlock, type UiField, type UiPage } from "@karakuri/client";
import { useCard, usePartsPage } from "@karakuri/client/react";
import { PluginToolAccess } from "../settings/PluginTools";
import { Markdown } from "../ui/Markdown";
import { ToolFiles } from "../chat/ToolFiles";
import { Badge, Button, Card, Checkbox, confirmAsk, Field, Hint, Input, ListInput, mono, Select, Textarea, Txt } from "../ui/kit";
import { useTheme } from "../ui/theme";

/** プラグインの画面の中だけ、そのプラグインの ID */
const PluginContext = createContext<string | undefined>(undefined);

type Act = (req: CardActionRequest) => Promise<boolean>;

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
      <PluginContext.Provider value={pluginId}>
          <Blocks blocks={page.blocks} act={act as Act} busy={busy} />
        </PluginContext.Provider>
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

/** 発言に添えたカード。答えを待っている間は、枠の色を変える */
/** bare なら、外枠を付けない（システムのお知らせ） */
export function MessageCardView({ messageId, card, bare }: { messageId: string; card: MessageCard; bare?: boolean }) {
  const t = useTheme();
  const { act, busy } = useCard(messageId);
  return (
    <View style={bare ? { gap: 12, paddingHorizontal: 16, paddingVertical: 4 } : { marginTop: 8, gap: 12, padding: 14, borderWidth: 1, borderRadius: 12, borderColor: card.waiting ? "#f59e0b" : t.cardBorder }}>
      {card.title ? <Text style={[s.small, { color: t.text }]}>{card.title}</Text> : null}
      <Blocks blocks={card.blocks} act={act} busy={busy} />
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
    case "file":
      return <ToolFiles files={[b]} />;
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
      return <PartsTable columns={b.columns} rows={b.rows} />;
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
    case "choices":
      return (
        <View style={{ gap: 8 }}>
          {b.options.map((o) => {
            const chosen = b.answer === o;
            const off = busy || b.closed || !act;
            return (
              <Pressable
                key={o}
                disabled={off}
                accessibilityRole="button"
                accessibilityState={{ selected: chosen, disabled: !!off }}
                onPress={() => void act?.({ say: o })}
                style={({ pressed }) => [
                  s.choice,
                  { borderColor: chosen ? t.text : t.cardBorder },
                  pressed ? { backgroundColor: t.secondaryHover } : null,
                  busy && !b.closed ? { opacity: 0.6 } : null,
                ]}
              >
                <Text style={{ flex: 1, fontSize: 14, lineHeight: 20, fontWeight: chosen ? "600" : "400", color: b.closed && !chosen ? t.subtle : t.text }}>{o}</Text>
                {chosen ? <Check size={16} color={t.text} accessibilityLabel="選んだもの" /> : null}
              </Pressable>
            );
          })}
          {b.closed ? b.answer ? null : <Hint small>選ばずに、会話が進みました</Hint> : <Hint small>入力欄に書いて答えることもできます</Hint>}
        </View>
      );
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
    case "toolAccess":
      return <ToolAccess tools={b.tools} />;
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

function ToolAccess({ tools }: { tools?: string[] }) {
  const pluginId = useContext(PluginContext);
  return pluginId ? <PluginToolAccess pluginId={pluginId} tools={tools} /> : null;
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

// 切れ目。漢字・かなは 1 字ずつ、ほかは空白までのひと続き（HTML の折り返しと同じ）
const WORDS = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]|[^\s\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]+/g;
const longestWord = (text: string) => (text.match(WORDS) ?? [""]).reduce((a, b) => (b.length > a.length ? b : a), "");
/** px-3 の左右 */
const CELL_PAD = 24;

/**
 * Web の <table className="w-full">（table-layout: auto）。列ごとに、折り返さない幅と一番長い語の幅を測り、
 * 収まれば中身の幅に合わせて余りを配り、収まらなければ折り返して縮め、それでも入らないときだけ横に動かす
 */
function PartsTable({ columns, rows }: { columns: string[]; rows: string[][] }) {
  const t = useTheme();
  const count = Math.max(columns.length, ...rows.map((r) => r.length));
  const cols = Array.from({ length: count }, (_, j) => [{ text: columns[j] ?? "", head: true }, ...rows.map((r) => ({ text: r[j] ?? "", head: false }))]);
  const [box, setBox] = useState(0);
  const [sizes, setSizes] = useState<Record<string, number>>({});
  const measured = (key: string) => (e: LayoutChangeEvent) => {
    const w = Math.ceil(e.nativeEvent.layout.width);
    setSizes((cur) => (cur[key] === w ? cur : { ...cur, [key]: w }));
  };
  const font = (head: boolean): TextStyle => (head ? { fontSize: 12, lineHeight: 16, fontWeight: "500" } : { fontSize: 14, lineHeight: 20 });
  const max = cols.map((c, j) => Math.max(...c.map((_, i) => sizes[`${j}.${i}.max`] ?? 0)) + CELL_PAD);
  const min = cols.map((c, j) => Math.max(...c.map((_, i) => sizes[`${j}.${i}.min`] ?? 0)) + CELL_PAD);
  const ready = box > 0 && cols.every((c, j) => c.every((_, i) => sizes[`${j}.${i}.max`] != null && sizes[`${j}.${i}.min`] != null));
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
  const sumMax = sum(max);
  const sumMin = sum(min);
  const widths = !ready
    ? undefined
    : sumMax <= box
      ? max.map((w) => (w * box) / sumMax) // 余りは中身の幅の割合で配る
      : sumMin < box
        ? max.map((w, j) => min[j]! + ((w - min[j]!) * (box - sumMin)) / (sumMax - sumMin))
        : min;
  const cell = (j: number) => (widths ? { width: widths[j] } : { flex: 1 });
  return (
    <View style={[s.box, { borderColor: t.cardBorder }]} onLayout={(e) => setBox(e.nativeEvent.layout.width - 2)}>
      {/* 測るだけ。折り返さない幅と、一番長い語の幅 */}
      <View pointerEvents="none" style={s.measure}>
        {cols.map((c, j) =>
          c.map((x, i) => (
            <View key={`${j}.${i}`} style={{ alignItems: "flex-start" }}>
              <Text onLayout={measured(`${j}.${i}.max`)} style={font(x.head)}>
                {x.text}
              </Text>
              <Text onLayout={measured(`${j}.${i}.min`)} style={font(x.head)}>
                {longestWord(x.text)}
              </Text>
            </View>
          )),
        )}
      </View>
      {/* 横スクロールの ScrollView は既定で flexGrow: 1。会話の道具のカードの中で縦に伸びないよう止める */}
      <ScrollView horizontal style={{ flexGrow: 0 }} scrollEnabled={!!widths && sumMin > box} contentContainerStyle={{ minWidth: "100%" }}>
        <View style={{ width: widths ? Math.max(box, sum(widths)) : box || undefined }}>
          <View style={[s.tr, { backgroundColor: t.nav }]}>
            {cols.map((c, j) => (
              <Text key={j} style={[s.td, cell(j), font(true), { color: t.subtle }]}>
                {c[0]!.text}
              </Text>
            ))}
          </View>
          {rows.map((_, i) => (
            <View key={i} style={[s.tr, { borderTopWidth: 1, borderColor: t.cardBorder }]}>
              {cols.map((c, j) => (
                <Text key={j} style={[s.td, cell(j), font(false), { color: t.text }]}>
                  {c[i + 1]!.text}
                </Text>
              ))}
            </View>
          ))}
        </View>
      </ScrollView>
    </View>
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
  choice: { flexDirection: "row", alignItems: "center", gap: 8, borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10 },
  tr: { flexDirection: "row" },
  // px-3 py-2 align-top
  td: { paddingHorizontal: 12, paddingVertical: 8 },
  measure: { position: "absolute", left: 0, top: 0, width: 10000, height: 0, overflow: "hidden", opacity: 0 },
  stat: { flex: 1, minWidth: 0, gap: 0, paddingHorizontal: 14, paddingVertical: 12 },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  form: { gap: 12, borderRadius: 8, padding: 14 },
});
