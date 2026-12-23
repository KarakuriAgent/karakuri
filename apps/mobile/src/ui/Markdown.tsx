// Markdown の表示。Web（react-markdown + GFM）と同じ記法（表、コード、リンク、取り消し線）を出す
import { memo, useState, type ReactNode } from "react";
import { Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View, type LayoutChangeEvent } from "react-native";
import * as Clipboard from "expo-clipboard";
import { Check, Copy } from "lucide-react-native";
import { Lexer, type Token, type Tokens } from "marked";
import { useLook, type Look } from "../chat/look";
import { mono } from "./kit";

/** 開いてよいリンクだけ。javascript: などは開かない */
const safeLink = (href: string) => /^(https?:|mailto:)/i.test(href);

function inline(tokens: Token[] | undefined, t: Look, key = ""): ReactNode[] {
  return (tokens ?? []).map((tok, i) => {
    const k = `${key}${i}`;
    switch (tok.type) {
      case "strong":
        return (
          <Text key={k} style={{ fontWeight: "700" }}>
            {inline((tok as Tokens.Strong).tokens, t, k)}
          </Text>
        );
      case "em":
        return (
          <Text key={k} style={{ fontStyle: "italic" }}>
            {inline((tok as Tokens.Em).tokens, t, k)}
          </Text>
        );
      case "del":
        return (
          <Text key={k} style={{ textDecorationLine: "line-through" }}>
            {inline((tok as Tokens.Del).tokens, t, k)}
          </Text>
        );
      case "codespan":
        return (
          // 入れ子の Text には余白を付けられないので、前後に詰めた空白を置いて px-1.5 の代わりにする（行の高さは変えない）
          <Text key={k} style={[s.codespan, { backgroundColor: t.codeInline }]}>
            <Text style={s.codePad}>{CODE_PAD}</Text>
            {(tok as Tokens.Codespan).text.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")}
            <Text style={s.codePad}>{CODE_PAD}</Text>
          </Text>
        );
      case "link": {
        const l = tok as Tokens.Link;
        return (
          <Text key={k} style={{ color: t.link, textDecorationLine: "underline" }} onPress={safeLink(l.href) ? () => void Linking.openURL(l.href) : undefined}>
            {inline(l.tokens, t, k)}
          </Text>
        );
      }
      case "image": {
        const im = tok as Tokens.Image;
        return (
          <Text key={k} style={{ color: t.link }} onPress={safeLink(im.href) ? () => void Linking.openURL(im.href) : undefined}>
            [画像: {im.text || im.href}]
          </Text>
        );
      }
      case "br":
        return <Text key={k}>{"\n"}</Text>;
      case "text": {
        const tx = tok as Tokens.Text;
        return tx.tokens ? <Text key={k}>{inline(tx.tokens, t, k)}</Text> : <Text key={k}>{unescape(tx.text)}</Text>;
      }
      case "escape":
        return <Text key={k}>{(tok as Tokens.Escape).text}</Text>;
      default:
        return <Text key={k}>{"raw" in tok ? String(tok.raw) : ""}</Text>;
    }
  });
}

/** 改行しない空白 2 つ（等幅でない字で約 6px。Web の px-1.5） */
const CODE_PAD = "\u00a0\u00a0";

const unescape = (s: string) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");

function blocks(tokens: Token[], t: Look, key = "", nested = false): ReactNode[] {
  const text = { color: t.text };
  let first = true;
  return tokens.map((tok, i) => {
    const k = `${key}${i}`;
    if (tok.type === "space" || tok.type === "def") return null;
    // .prose-chat > * + * の mt-3。入れ子の中は詰める
    const top = nested || first ? 0 : 12;
    first = false;
    switch (tok.type) {
      case "paragraph":
        return (
          <Text key={k} style={[s.p, text, { marginTop: top }]} selectable>
            {inline((tok as Tokens.Paragraph).tokens, t, k)}
          </Text>
        );
      case "heading": {
        const h = tok as Tokens.Heading;
        // h1・h2 は mt-5、h3 は mt-4（最初の行でも空ける）
        return (
          <Text key={k} style={[s.p, text, { fontWeight: "600", fontSize: h.depth <= 1 ? 20 : h.depth === 2 ? 18 : 16, marginTop: nested ? 0 : h.depth <= 2 ? 20 : 16 }]} selectable>
            {inline(h.tokens, t, k)}
          </Text>
        );
      }
      case "code":
        return (
          <CodeBlock key={k} text={(tok as Tokens.Code).text} t={t} top={top} />
        );
      case "blockquote":
        return (
          <View key={k} style={[s.quote, { borderColor: t.rule, marginTop: top }]}>
            {blocks((tok as Tokens.Blockquote).tokens, { ...t, text: t.quote }, k, true)}
          </View>
        );
      case "list": {
        const l = tok as Tokens.List;
        const start = typeof l.start === "number" ? l.start : 1;
        return (
          <View key={k} style={{ marginTop: top }}>
            {l.items.map((item, j) => (
              <View key={j} style={[s.item, j > 0 && { marginTop: 4 }]}>
                <Text style={[text, s.bullet]}>{item.task ? (item.checked ? "☑" : "☐") : l.ordered ? `${start + j}.` : "•"}</Text>
                <View style={{ flex: 1 }}>{blocks(item.tokens, t, `${k}-${j}-`, true)}</View>
              </View>
            ))}
          </View>
        );
      }
      case "table":
        return <Table key={k} table={tok as Tokens.Table} t={t} k={k} top={top} />;
      case "hr":
        return <View key={k} style={[s.hr, { backgroundColor: t.rule, marginTop: top }]} />;
      case "text": {
        const tx = tok as Tokens.Text;
        return (
          <Text key={k} style={[s.p, text, { marginTop: top }]} selectable>
            {tx.tokens ? inline(tx.tokens, t, k) : unescape(tx.text)}
          </Text>
        );
      }
      default:
        return (
          <Text key={k} style={[s.p, text, { marginTop: top }]} selectable>
            {"raw" in tok ? String(tok.raw) : ""}
          </Text>
        );
    }
  });
}

/** コードの枠。右上のボタンで中身をコピーできる */
function CodeBlock({ text, t, top }: { text: string; t: Look; top: number }) {
  const [done, setDone] = useState(false);
  const Icon = done ? Check : Copy;
  return (
    <View style={{ marginTop: top }}>
      <ScrollView horizontal style={[s.code, { backgroundColor: t.codeBlock }]} contentContainerStyle={{ padding: 16, paddingRight: 48 }}>
        <Text style={s.mono} selectable>
          {text}
        </Text>
      </ScrollView>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="コードをコピー"
        hitSlop={8}
        style={({ pressed }) => [s.copy, pressed && { backgroundColor: "#3f3f46" }]}
        onPress={async () => {
          await Clipboard.setStringAsync(text);
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        }}
      >
        <Icon size={14} color="#d4d4d8" />
      </Pressable>
    </View>
  );
}

/** 表。列の幅をそろえるため、一度測ってから一番広いものに合わせる */
function Table({ table: tb, t, k, top }: { table: Tokens.Table; t: Look; k: string; top: number }) {
  const [widths, setWidths] = useState<number[]>([]);
  const measure = (j: number) => (e: LayoutChangeEvent) => {
    const w = Math.ceil(e.nativeEvent.layout.width);
    setWidths((cur) => (w > (cur[j] ?? 0) ? Object.assign([...cur], { [j]: w }) : cur));
  };
  const cell = (j: number) => [s.cell, { borderColor: t.rule, color: t.text }, widths[j] ? { width: widths[j] } : null];
  return (
    <ScrollView horizontal style={[s.tableWrap, { marginTop: top }]}>
      <View style={{ borderColor: t.rule, borderTopWidth: 1, borderLeftWidth: 1 }}>
        <View style={[s.row, { backgroundColor: t.th }]}>
          {tb.header.map((c, j) => (
            <Text key={j} onLayout={measure(j)} style={[cell(j), { fontWeight: "600", textAlign: "center" }]}>
              {inline(c.tokens, t, `${k}h${j}`)}
            </Text>
          ))}
        </View>
        {tb.rows.map((row, r) => (
          <View key={r} style={s.row}>
            {row.map((c, j) => (
              <Text key={j} onLayout={measure(j)} style={cell(j)}>
                {inline(c.tokens, t, `${k}r${r}c${j}`)}
              </Text>
            ))}
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const t = useLook();
  let tokens: Token[];
  try {
    tokens = Lexer.lex(text, { gfm: true });
  } catch {
    return <Text style={{ color: t.text }}>{text}</Text>;
  }
  return <View>{blocks(tokens, t)}</View>;
});

// Web の .prose-chat（index.css）を移したもの
const s = StyleSheet.create({
  p: { fontSize: 15, lineHeight: 28 },
  // rounded bg-black/6 px-1.5 text-[0.85em]
  codespan: { fontFamily: mono, fontSize: 12.75 },
  codePad: { fontFamily: Platform.select({ android: "sans-serif", ios: "System" }) },
  // 横スクロールの ScrollView は既定で flexGrow: 1 なので、止めないと縦に伸びて会話の一覧が重なる
  code: { borderRadius: 8, flexGrow: 0 },
  copy: { position: "absolute", top: 8, right: 8, borderRadius: 6, padding: 8, backgroundColor: "#27272a" },
  mono: { fontFamily: mono, fontSize: 13, lineHeight: 24, color: "#f4f4f5" },
  quote: { borderLeftWidth: 4, paddingLeft: 16 },
  item: { flexDirection: "row" },
  bullet: { width: 24, paddingRight: 8, textAlign: "right", fontSize: 15, lineHeight: 28 },
  tableWrap: { flexGrow: 0 },
  row: { flexDirection: "row" },
  cell: { maxWidth: 280, paddingHorizontal: 12, paddingVertical: 6, fontSize: 14, lineHeight: 20, borderRightWidth: 1, borderBottomWidth: 1 },
  hr: { height: 1 },
});
