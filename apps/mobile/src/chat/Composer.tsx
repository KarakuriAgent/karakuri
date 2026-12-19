// 入力欄。画像の添付、送信、実行中の停止
import { ArrowUp, Plus, Square } from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import { Image, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import * as ImagePicker from "expo-image-picker";
import type { UserInput } from "@karakuri/client";
import { showToast } from "../platform/toast";
import { useTheme } from "../ui/theme";

type Img = { mimeType: string; data: string };

const MAX_IMAGES = 4;

export function Composer({
  running,
  disabled,
  restore,
  onSend,
  onAbort,
  onDraft,
  extra,
  focusKey,
}: {
  running: boolean;
  disabled?: boolean;
  /** 届かなかった入力。入力欄に戻す */
  restore?: UserInput | null;
  onSend(input: UserInput): void;
  onAbort?(): void;
  /** 入力中の文（長期記憶を先に探しておく） */
  onDraft?(text: string): void;
  /** 入力欄の上に出すもの（モデルの切り替えなど） */
  extra?: React.ReactNode;
  /** 変わるたびに入力欄にカーソルを置く（クイック設定のタイルから開いたとき） */
  focusKey?: string;
}) {
  const t = useTheme();
  const input = useRef<React.ComponentRef<typeof TextInput>>(null);
  useEffect(() => {
    if (!focusKey) return;
    const id = setTimeout(() => input.current?.focus(), 300);
    return () => clearTimeout(id);
  }, [focusKey]);
  const [text, setText] = useState("");
  const [images, setImages] = useState<Img[]>([]);

  useEffect(() => {
    if (!restore) return;
    setText(restore.text);
    setImages(restore.images ?? []);
  }, [restore]);

  useEffect(() => {
    if (!onDraft || text.trim().length < 4) return;
    const id = setTimeout(() => onDraft(text), 600);
    return () => clearTimeout(id);
  }, [text, onDraft]);

  const pick = async () => {
    const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], base64: true, quality: 0.8, allowsMultipleSelection: true, selectionLimit: MAX_IMAGES - images.length });
    if (r.canceled) return;
    const picked = r.assets.flatMap((a) => (a.base64 ? [{ mimeType: a.mimeType ?? "image/jpeg", data: a.base64 }] : []));
    if (picked.length < r.assets.length) showToast("読み込めなかった画像があります", "error");
    setImages((cur) => [...cur, ...picked].slice(0, MAX_IMAGES));
  };

  const send = () => {
    const body = text.trim();
    if (!body && !images.length) return;
    onSend({ text: body, ...(images.length ? { images } : {}) });
    setText("");
    setImages([]);
  };

  return (
    <View style={[s.wrap, { borderColor: t.border, backgroundColor: t.bg }]}>
      {extra}
      {images.length > 0 && (
        <View style={s.images}>
          {images.map((im, i) => (
            <Pressable key={i} onPress={() => setImages((cur) => cur.filter((_, j) => j !== i))} accessibilityLabel="画像を外す">
              <Image source={{ uri: `data:${im.mimeType};base64,${im.data}` }} style={s.thumb} />
            </Pressable>
          ))}
        </View>
      )}
      <View style={s.row}>
        <Pressable onPress={() => void pick()} disabled={images.length >= MAX_IMAGES} style={s.icon} accessibilityLabel="画像を添付">
          <Plus size={22} color={t.muted} />
        </Pressable>
        <TextInput
          ref={input}
          value={text}
          onChangeText={setText}
          placeholder="メッセージ"
          placeholderTextColor={t.muted}
          multiline
          editable={!disabled}
          style={[s.input, { color: t.text, backgroundColor: t.surface }]}
        />
        {running && onAbort && !text.trim() ? (
          <Pressable onPress={onAbort} style={[s.send, { backgroundColor: t.surface2 }]} accessibilityLabel="止める">
            <Square size={14} color={t.text} fill={t.text} />
          </Pressable>
        ) : (
          <Pressable onPress={send} disabled={disabled || (!text.trim() && !images.length)} style={[s.send, { backgroundColor: t.primary, opacity: !text.trim() && !images.length ? 0.4 : 1 }]} accessibilityLabel="送信">
            <ArrowUp size={18} color={t.onPrimary} />
          </Pressable>
        )}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 10, paddingTop: 8, paddingBottom: 8, gap: 8 },
  images: { flexDirection: "row", gap: 8 },
  thumb: { width: 56, height: 56, borderRadius: 8 },
  row: { flexDirection: "row", alignItems: "flex-end", gap: 8 },
  icon: { width: 36, height: 40, alignItems: "center", justifyContent: "center" },
  input: { flex: 1, maxHeight: 160, minHeight: 40, borderRadius: 20, paddingHorizontal: 14, paddingTop: 10, paddingBottom: 10, fontSize: 15 },
  send: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
});
