// 入力欄。画像の添付、送信、実行中の停止
import { ArrowUp, BookText, ImagePlus, MessageCircleQuestion, Plus, Square, X } from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import { Image, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import * as ImagePicker from "expo-image-picker";
import type { ToolPromptResult, ToolProviderView, UserInput } from "@karakuri/client";
import { Modal } from "../ui/kit";
import { PromptPicker } from "./PromptPicker";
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
  allowImages = true,
  sendWhileRunning = true,
  question,
  promptProviders = [],
  insertion,
  attached = [],
  placeholder,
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
  /** モデルが画像を読めるか。読めなければ添付させない */
  allowImages?: boolean;
  /** 実行中でも送れるか（Bot は順番待ちに入る。チャットは送れない） */
  sendWhileRunning?: boolean;
  /** 承認のカードについての質問を書いているとき。実行中でも送れる */
  question?: { text: string; onCancel(): void };
  /** 定型文を選べる提供元 */
  promptProviders?: ToolProviderView[];
  /** 変わったら、今の入力の後ろに足す */
  insertion?: { text: string };
  /** 発言に添えるもの（MCP Apps の画面の内容） */
  attached?: { id: string; name: string; text: string; remove(): void }[];
  /** 入力欄の案内（相手の名前など） */
  placeholder?: string;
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
    if (insertion) setText((cur) => [cur.trimEnd(), insertion.text].filter(Boolean).join("\n\n"));
  }, [insertion]);

  const [menu, setMenu] = useState(false);
  const [picking, setPicking] = useState(false);
  /** 入れるだけ。送るのはユーザー */
  const insertPrompt = (r: ToolPromptResult) => {
    setPicking(false);
    setText((cur) => [cur.trimEnd(), r.text].filter(Boolean).join("\n\n"));
    if (r.images.length) {
      if (allowImages) setImages((cur) => [...cur, ...r.images].slice(0, MAX_IMAGES));
      else showToast("このモデルは画像を読めないため、定型文の画像は入れませんでした");
    }
    input.current?.focus();
  };
  const open = !running || sendWhileRunning || !!question;
  const imageBlocked = !question && !allowImages && images.length > 0;
  const canAttach = !question && allowImages && images.length < MAX_IMAGES;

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
    if (!open || imageBlocked || (question && images.length)) return;
    onSend({ text: body, ...(images.length ? { images } : {}) });
    setText("");
    setImages([]);
  };

  return (
    <View style={[s.wrap, { borderColor: t.border, backgroundColor: t.bg }]}>
      {question ? (
        <View style={s.chipRow}>
          <MessageCircleQuestion size={16} color={t.warn} />
          <Text style={{ flex: 1, fontSize: 12, color: t.warn }}>
            {question.text}
            {images.length > 0 ? "。画像は付けられないので、外してください" : ""}
          </Text>
          <Pressable onPress={question.onCancel} accessibilityLabel="質問をやめる" hitSlop={8}>
            <X size={16} color={t.warn} />
          </Pressable>
        </View>
      ) : (
        extra
      )}
      {!question && attached.length > 0 && (
        <View style={s.chips}>
          {attached.map((a) => (
            <View key={a.id} style={[s.chip, { backgroundColor: t.surface2 }]}>
              <Text numberOfLines={1} style={{ fontSize: 12, color: t.text, flexShrink: 1 }}>
                画面「{a.name}」の内容を添える
              </Text>
              <Pressable onPress={a.remove} accessibilityLabel={`「${a.name}」の内容を添えない`} hitSlop={8}>
                <X size={14} color={t.text} />
              </Pressable>
            </View>
          ))}
        </View>
      )}
      {imageBlocked ? <Text style={{ fontSize: 12, color: t.danger }}>このモデルは画像を読めません。画像を外してください</Text> : null}
      {picking && <PromptPicker providers={promptProviders} onPick={insertPrompt} onClose={() => setPicking(false)} />}
      <Modal open={menu} onClose={() => setMenu(false)} title="添える">
        <Pressable
          disabled={!canAttach}
          onPress={() => {
            setMenu(false);
            void pick();
          }}
          style={[s.menuItem, { opacity: canAttach ? 1 : 0.4 }]}
        >
          <ImagePlus size={18} color={t.label} />
          <Text style={{ fontSize: 15, color: t.text }}>{allowImages ? "画像" : "画像（このモデルは読めません）"}</Text>
        </Pressable>
        <Pressable
          onPress={() => {
            setMenu(false);
            setPicking(true);
          }}
          style={s.menuItem}
        >
          <BookText size={18} color={t.label} />
          <Text style={{ fontSize: 15, color: t.text }}>定型文</Text>
        </Pressable>
      </Modal>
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
        <Pressable
          onPress={() => (promptProviders.length && !question ? setMenu(true) : void pick())}
          disabled={!promptProviders.length && !canAttach}
          style={[s.icon, { opacity: !promptProviders.length && !canAttach ? 0.4 : 1 }]}
          accessibilityLabel={promptProviders.length ? "画像や定型文を添える" : "画像を添付"}
        >
          <Plus size={22} color={t.muted} />
        </Pressable>
        <TextInput
          ref={input}
          value={text}
          onChangeText={setText}
          placeholder={question ? "質問を書く" : (placeholder ?? "メッセージ")}
          placeholderTextColor={t.muted}
          multiline
          editable={!disabled}
          style={[s.input, { color: t.text, backgroundColor: t.surface }]}
        />
        {running && onAbort && (!text.trim() || !open) ? (
          <Pressable onPress={onAbort} style={[s.send, { backgroundColor: t.surface2 }]} accessibilityLabel="止める">
            <Square size={14} color={t.text} fill={t.text} />
          </Pressable>
        ) : (
          <Pressable onPress={send} disabled={disabled || !open || imageBlocked || (!text.trim() && !images.length)} style={[s.send, { backgroundColor: t.primary, opacity: !open || imageBlocked || (!text.trim() && !images.length) ? 0.4 : 1 }]} accessibilityLabel="送信">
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
  chipRow: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 4 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  chip: { flexDirection: "row", alignItems: "center", gap: 4, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 4, maxWidth: "100%" },
  menuItem: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12, paddingHorizontal: 8 },
  send: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
});
