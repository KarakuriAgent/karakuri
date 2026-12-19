// Markdown の表示。Web（react-markdown + GFM）と同じ記法（表、コード、リンク、取り消し線）を出す
import { memo, type ReactNode } from "react";
import { Linking, ScrollView, StyleSheet, Text, View } from "react-native";
import { Lexer, type Token, type Tokens } from "marked";
import { useTheme, type Theme } from "./theme";

/** 開いてよいリンクだけ。javascript: などは開かない */
const safeLink = (href: string) => /^(https?:|mailto:)/i.test(href);

function inline(tokens: Token[] | undefined, t: Theme, key = ""): ReactNode[] {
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
          <Text key={k} style={[s.codespan, { backgroundColor: t.code }]}>
            {(tok as Tokens.Codespan).text.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")}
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

const unescape = (s: string) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");

function blocks(tokens: Token[], t: Theme, key = ""): ReactNode[] {
  const text = { color: t.text };
  return tokens.map((tok, i) => {
    const k = `${key}${i}`;
    switch (tok.type) {
      case "space":
      case "def":
        return null;
      case "paragraph":
        return (
          <Text key={k} style={[s.p, text]} selectable>
            {inline((tok as Tokens.Paragraph).tokens, t, k)}
          </Text>
        );
      case "heading": {
        const h = tok as Tokens.Heading;
        return (
          <Text key={k} style={[s.p, text, { fontWeight: "700", fontSize: h.depth <= 1 ? 22 : h.depth === 2 ? 19 : 17 }]} selectable>
            {inline(h.tokens, t, k)}
          </Text>
        );
      }
      case "code":
        return (
          <ScrollView key={k} horizontal style={[s.code, { backgroundColor: t.code }]}>
            <Text style={[s.mono, text]} selectable>
              {(tok as Tokens.Code).text}
            </Text>
          </ScrollView>
        );
      case "blockquote":
        return (
          <View key={k} style={[s.quote, { borderColor: t.border }]}>
            {blocks((tok as Tokens.Blockquote).tokens, t, k)}
          </View>
        );
      case "list": {
        const l = tok as Tokens.List;
        const start = typeof l.start === "number" ? l.start : 1;
        return (
          <View key={k} style={s.list}>
            {l.items.map((item, j) => (
              <View key={j} style={s.item}>
                <Text style={[text, s.bullet]}>{item.task ? (item.checked ? "☑" : "☐") : l.ordered ? `${start + j}.` : "•"}</Text>
                <View style={{ flex: 1 }}>{blocks(item.tokens, t, `${k}-${j}-`)}</View>
              </View>
            ))}
          </View>
        );
      }
      case "table": {
        const tb = tok as Tokens.Table;
        return (
          <ScrollView key={k} horizontal style={s.tableWrap}>
            <View style={[s.table, { borderColor: t.border }]}>
              <View style={[s.row, { backgroundColor: t.surface }]}>
                {tb.header.map((c, j) => (
                  <Text key={j} style={[s.cell, text, { fontWeight: "600", borderColor: t.border }]}>
                    {inline(c.tokens, t, `${k}h${j}`)}
                  </Text>
                ))}
              </View>
              {tb.rows.map((row, r) => (
                <View key={r} style={s.row}>
                  {row.map((c, j) => (
                    <Text key={j} style={[s.cell, text, { borderColor: t.border }]}>
                      {inline(c.tokens, t, `${k}r${r}c${j}`)}
                    </Text>
                  ))}
                </View>
              ))}
            </View>
          </ScrollView>
        );
      }
      case "hr":
        return <View key={k} style={[s.hr, { backgroundColor: t.border }]} />;
      case "text": {
        const tx = tok as Tokens.Text;
        return (
          <Text key={k} style={[s.p, text]} selectable>
            {tx.tokens ? inline(tx.tokens, t, k) : unescape(tx.text)}
          </Text>
        );
      }
      default:
        return (
          <Text key={k} style={[s.p, text]} selectable>
            {"raw" in tok ? String(tok.raw) : ""}
          </Text>
        );
    }
  });
}

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const t = useTheme();
  let tokens: Token[];
  try {
    tokens = Lexer.lex(text, { gfm: true });
  } catch {
    return <Text style={{ color: t.text }}>{text}</Text>;
  }
  return <View style={s.root}>{blocks(tokens, t)}</View>;
});

const s = StyleSheet.create({
  root: { gap: 8 },
  p: { fontSize: 15, lineHeight: 23 },
  codespan: { fontFamily: "monospace", fontSize: 13.5 },
  code: { borderRadius: 8, padding: 10 },
  mono: { fontFamily: "monospace", fontSize: 13, lineHeight: 19 },
  quote: { borderLeftWidth: 3, paddingLeft: 10, gap: 6 },
  list: { gap: 4 },
  item: { flexDirection: "row", gap: 6 },
  bullet: { fontSize: 15, lineHeight: 23, minWidth: 16 },
  tableWrap: { flexGrow: 0 },
  table: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 6 },
  row: { flexDirection: "row" },
  cell: { minWidth: 90, maxWidth: 240, padding: 6, fontSize: 14, borderWidth: StyleSheet.hairlineWidth },
  hr: { height: StyleSheet.hairlineWidth, marginVertical: 4 },
});
