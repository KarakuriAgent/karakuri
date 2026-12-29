// 入力欄。画像の添付、送信、実行中の停止。Web の Composer（丸い角の浮いた欄）と同じ見た目
import { AlertTriangle, ArrowUp, FileText, ImagePlus, MessageCircleQuestion, Plus, Square, X } from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import { Image, Modal as RNModal, Pressable, StyleSheet, Text, TextInput, useWindowDimensions, View } from "react-native";
import * as ImagePicker from "expo-image-picker";
import { base64Source, type ToolPromptResult, type ToolProviderView, type UserInput } from "@karakuri/client";
import { useAttachments } from "@karakuri/client/react";
import { PromptPicker } from "./PromptPicker";
import { showToast } from "../platform/toast";
import { shadow, useLook } from "./look";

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
  /** 欄の中の上に出すもの。会話の画面はモデルの切り替えを欄の外に出すので、ふだんは使わない */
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
  const l = useLook();
  const input = useRef<React.ComponentRef<typeof TextInput>>(null);
  useEffect(() => {
    if (!focusKey) return;
    const id = setTimeout(() => input.current?.focus(), 300);
    return () => clearTimeout(id);
  }, [focusKey]);
  const [text, setText] = useState("");
  const attachments = useAttachments();
  const images = attachments.items;

  useEffect(() => {
    if (!restore) return;
    setText(restore.text);
    attachments.restore(restore.attachments);
  }, [restore]);

  useEffect(() => {
    if (insertion) setText((cur) => [cur.trimEnd(), insertion.text].filter(Boolean).join("\n\n"));
  }, [insertion]);

  useEffect(() => {
    if (question) input.current?.focus();
  }, [!!question]);

  const [menu, setMenu] = useState<{ x: number; y: number }>();
  const [picking, setPicking] = useState(false);
  const plus = useRef<React.ComponentRef<typeof View>>(null);
  const win = useWindowDimensions();
  /** 入れるだけ。送るのはユーザー */
  const insertPrompt = (r: ToolPromptResult) => {
    setPicking(false);
    setText((cur) => [cur.trimEnd(), r.text].filter(Boolean).join("\n\n"));
    if (r.images.length) {
      if (allowImages) for (const img of r.images.slice(0, MAX_IMAGES - images.length)) attachments.add(base64Source(img.data, "image", img.mimeType), img);
      else showToast("このモデルは画像を読めないため、定型文の画像は入れませんでした");
    }
    input.current?.focus();
  };
  const open = !running || sendWhileRunning || !!question;
  const imageBlocked = !question && !allowImages && images.length > 0;
  const canAttach = !question && allowImages && images.length < MAX_IMAGES;
  const canSend = open && !disabled && (text.trim().length > 0 || images.length > 0) && !(question && images.length) && !imageBlocked && !attachments.uploading;

  useEffect(() => {
    if (!onDraft || text.trim().length < 4) return;
    const id = setTimeout(() => onDraft(text), 600);
    return () => clearTimeout(id);
  }, [text, onDraft]);

  const pick = async () => {
    const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], base64: true, quality: 0.8, allowsMultipleSelection: true, selectionLimit: MAX_IMAGES - images.length });
    if (r.canceled) return;
    const picked = r.assets.flatMap((a) => (a.base64 ? [{ mimeType: a.mimeType ?? "image/jpeg", data: a.base64, name: a.fileName ?? "image.jpg" }] : []));
    if (picked.length < r.assets.length) showToast("読み込めなかった画像があります", "error");
    // 付けた時点で送り始める
    for (const p of picked.slice(0, MAX_IMAGES - images.length)) attachments.add(base64Source(p.data, p.name, p.mimeType), p);
  };

  const send = () => {
    if (!canSend) return;
    onSend({ text: text.trim(), ...(attachments.ready.length ? { attachments: attachments.ready } : {}) });
    setText("");
    attachments.clear();
  };

  const openMenu = () => plus.current?.measureInWindow((x, y) => setMenu({ x, y }));

  return (
    <View style={[s.wrap, { backgroundColor: l.composer, boxShadow: shadow.sm }]}>
      {extra}
      {!question && attached.length > 0 && (
        <View style={s.chips}>
          {attached.map((a) => (
            <View key={a.id} style={[s.chip, { backgroundColor: l.chip }]}>
              <Text numberOfLines={1} style={{ fontSize: 12, color: l.text, flexShrink: 1 }}>
                画面「{a.name}」の内容を添える
              </Text>
              <Pressable onPress={a.remove} accessibilityLabel={`「${a.name}」の内容を添えない`} hitSlop={8}>
                <X size={14} color={l.text} />
              </Pressable>
            </View>
          ))}
        </View>
      )}
      {picking && <PromptPicker providers={promptProviders} onPick={insertPrompt} onClose={() => setPicking(false)} />}
      {question ? (
        <View style={s.note}>
          <MessageCircleQuestion size={16} color={l.amberText} />
          <Text style={[s.noteText, { color: l.amberText }]}>
            {question.text}
            {images.length > 0 ? "。画像は付けられないので、外してください" : ""}
          </Text>
          <Pressable onPress={question.onCancel} accessibilityLabel="質問をやめる" hitSlop={8}>
            <X size={16} color={l.amberText} />
          </Pressable>
        </View>
      ) : null}
      {imageBlocked ? (
        <View style={s.note}>
          <AlertTriangle size={16} color={l.amberText} />
          <Text style={[s.noteText, { color: l.amberText }]}>このモデルは画像を読めないため、画像を外すか対応モデルを選んでください</Text>
        </View>
      ) : null}
      {images.length > 0 && (
        <View style={s.images}>
          {images.map((im) => (
            <View key={im.key}>
              <Image source={{ uri: `data:${im.mimeType};base64,${im.data}` }} style={[s.thumb, !im.id && { opacity: 0.5 }]} />
              {/* 送っている途中は、下に進み具合を出す */}
              {!im.id && (
                <View style={s.progress} accessibilityRole="progressbar" accessibilityLabel="画像を送っています" accessibilityValue={{ min: 0, max: 100, now: Math.round(im.progress * 100) }}>
                  <View style={[s.progressBar, { width: `${Math.max(8, im.progress * 100)}%` }]} />
                </View>
              )}
              <Pressable onPress={() => attachments.remove(im.key)} accessibilityLabel="画像を外す" hitSlop={8} style={[s.unpick, { backgroundColor: l.solid }]}>
                <X size={12} color={l.onSolid} />
              </Pressable>
            </View>
          ))}
        </View>
      )}
      <View style={s.row}>
        {(allowImages || promptProviders.length > 0) && !question ? (
          <View ref={plus} collapsable={false}>
            <Pressable
              onPress={() => (promptProviders.length ? openMenu() : void pick())}
              disabled={!promptProviders.length && !canAttach}
              style={({ pressed }) => [s.plus, pressed && { backgroundColor: l.codeInline }, { opacity: !promptProviders.length && !canAttach ? 0.4 : 1 }]}
              accessibilityLabel={promptProviders.length ? "追加" : "画像を添付"}
            >
              <Plus size={20} color={l.text} />
            </Pressable>
          </View>
        ) : (
          <View style={{ width: 8 }} />
        )}
        <TextInput
          ref={input}
          value={text}
          onChangeText={setText}
          placeholder={question ? "例：実行すると何が変わる？" : (placeholder ?? "メッセージを入力")}
          placeholderTextColor={l.muted}
          multiline
          editable={!disabled}
          style={[s.input, { color: l.text }]}
        />
        {running && onAbort ? (
          <Pressable onPress={onAbort} style={[s.send, { backgroundColor: l.solid }]} accessibilityLabel="停止">
            <Square size={16} color={l.onSolid} fill={l.onSolid} />
          </Pressable>
        ) : null}
        {open ? (
          <Pressable onPress={send} disabled={!canSend} style={[s.send, canSend && { backgroundColor: l.solid }]} accessibilityLabel="送信">
            <ArrowUp size={16} color={canSend ? l.onSolid : l.sendOff} />
          </Pressable>
        ) : null}
      </View>
      {/* 「+」の上に開く小さなメニュー */}
      <RNModal visible={!!menu} transparent animationType="fade" onRequestClose={() => setMenu(undefined)} statusBarTranslucent navigationBarTranslucent>
        <Pressable style={StyleSheet.absoluteFill} onPress={() => setMenu(undefined)} />
        {menu && (
          <View style={[s.menu, { left: menu.x, bottom: win.height - menu.y + 8, backgroundColor: l.sheet, borderColor: l.sheetBorder, boxShadow: shadow.xl }]}>
            {allowImages && (
              <Pressable
                disabled={!canAttach}
                onPress={() => {
                  setMenu(undefined);
                  void pick();
                }}
                style={({ pressed }) => [s.item, pressed && { backgroundColor: l.hover }, !canAttach && { opacity: 0.4 }]}
              >
                <ImagePlus size={16} color={l.text} />
                <Text style={{ fontSize: 14, color: l.text }}>画像を添付</Text>
              </Pressable>
            )}
            <Pressable
              onPress={() => {
                setMenu(undefined);
                setPicking(true);
              }}
              style={({ pressed }) => [s.item, pressed && { backgroundColor: l.hover }]}
            >
              <FileText size={16} color={l.text} />
              <Text style={{ fontSize: 14, color: l.text }}>定型文</Text>
            </Pressable>
          </View>
        )}
      </RNModal>
    </View>
  );
}

const s = StyleSheet.create({
  // rounded-[1.75rem] bg-zinc-100 shadow-sm
  wrap: { borderRadius: 28 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6, paddingHorizontal: 16, paddingTop: 12 },
  chip: { flexDirection: "row", alignItems: "center", gap: 4, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4, maxWidth: "100%" },
  note: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingTop: 12 },
  noteText: { flex: 1, fontSize: 12, lineHeight: 16 },
  images: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingHorizontal: 16, paddingTop: 12 },
  progress: { position: "absolute", left: 6, right: 6, bottom: 6, height: 4, borderRadius: 2, overflow: "hidden", backgroundColor: "rgba(0,0,0,0.2)" },
  progressBar: { height: "100%", backgroundColor: "#fff" },
  thumb: { width: 64, height: 64, borderRadius: 8 },
  unpick: { position: "absolute", top: -6, right: -6, borderRadius: 999, padding: 2 },
  // flex items-end gap-1 p-2
  row: { flexDirection: "row", alignItems: "flex-end", gap: 4, padding: 8 },
  plus: { borderRadius: 999, padding: 10 },
  // px-1.5 py-1.5 text-[16px] leading-7 max-h-60
  input: { flex: 1, minWidth: 0, maxHeight: 240, paddingHorizontal: 6, paddingVertical: 6, fontSize: 16, lineHeight: 28, textAlignVertical: "center" },
  send: { margin: 2, borderRadius: 999, padding: 10 },
  menu: { position: "absolute", width: 192, overflow: "hidden", borderRadius: 16, borderWidth: 1, paddingVertical: 6 },
  item: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16, paddingVertical: 8 },
});
