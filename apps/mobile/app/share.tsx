// ほかのアプリの「共有」から届いた文字・URL・画像を、Bot に送る（docs/mobile-app.md 5 章「共有メニュー」）
import { useEffect, useState } from "react";
import { Image, View } from "react-native";
import { router } from "expo-router";
import { useShareIntentContext } from "expo-share-intent";
import { Send } from "lucide-react-native";
import { useApp, useClient } from "@karakuri/client/react";
import { shrink } from "../src/platform/image";
import { Page } from "../src/settings/Page";
import { Button, Field, Hint, Select, Textarea } from "../src/ui/kit";
import { useTheme } from "../src/ui/theme";

const MAX_IMAGES = 4;

export default function Share() {
  const { api } = useClient();
  const t = useTheme();
  const { bots, settings, report } = useApp();
  const { shareIntent, resetShareIntent } = useShareIntentContext();
  const [botId, setBotId] = useState(settings.mainBotId ?? bots[0]?.id);
  const [text, setText] = useState("");
  const [images, setImages] = useState<{ mimeType: string; data: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    if (!botId && (settings.mainBotId ?? bots[0]?.id)) setBotId(settings.mainBotId ?? bots[0]?.id);
  }, [botId, bots, settings.mainBotId]);

  // 届いたものを、送る形にする。共有の中身は 1 度だけ読む
  useEffect(() => {
    let live = true;
    void (async () => {
      const shared = [shareIntent.meta?.title && shareIntent.webUrl && !shareIntent.text?.includes(shareIntent.meta.title) ? shareIntent.meta.title : undefined, shareIntent.text ?? shareIntent.webUrl]
        .filter(Boolean)
        .join("\n");
      const files = (shareIntent.files ?? []).filter((f) => f.mimeType.startsWith("image/")).slice(0, MAX_IMAGES);
      const read = await Promise.all(files.map((f) => shrink(f.path, 1600).catch(() => undefined)));
      if (!live) return;
      setText(shared);
      setImages(read.filter((x): x is { mimeType: string; data: string } => !!x));
      if (read.some((x) => !x)) report(new Error("読み込めなかった画像があります"));
      setLoading(false);
    })();
    return () => void (live = false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const close = () => {
    resetShareIntent();
    if (router.canGoBack()) router.back();
    else router.replace("/");
  };

  const send = async () => {
    if (!botId || (!text.trim() && !images.length)) return;
    setSending(true);
    try {
      await api.sendBot(botId, { text: text.trim(), ...(images.length ? { images } : {}) });
      resetShareIntent();
      router.replace(`/b/${botId}`);
    } catch (e) {
      report(e);
    } finally {
      setSending(false);
    }
  };

  const others = (shareIntent.files ?? []).filter((f) => !f.mimeType.startsWith("image/")).length;
  return (
    <Page title="Bot に送る" fallback="/">
      <Field label="送り先">
        <Select title="送り先" value={botId} options={bots.map((b) => ({ value: b.id, label: b.id === settings.mainBotId ? `${b.name}（メイン）` : b.name }))} onChange={setBotId} placeholder="Bot を選んでください" />
      </Field>
      <Field label="メッセージ" hint="一言添えられます">
        <Textarea rows={6} value={text} onChangeText={setText} placeholder={loading ? "読み込んでいます…" : "メッセージ"} />
      </Field>
      {images.length > 0 && (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {images.map((im, i) => (
            <Image key={i} source={{ uri: `data:${im.mimeType};base64,${im.data}` }} style={{ width: 88, height: 88, borderRadius: 8, borderWidth: 1, borderColor: t.cardBorder }} />
          ))}
        </View>
      )}
      {others > 0 && <Hint>画像のほかのファイル（{others} 個）は送れません。</Hint>}
      {/* Web の Modal の footer と同じく、右に寄せて「やめる」「送る」の順 */}
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
        <Button onPress={close}>やめる</Button>
        <Button variant="primary" icon={Send} loading={sending} disabled={loading || !botId || (!text.trim() && !images.length)} onPress={() => void send()}>
          送る
        </Button>
      </View>
    </Page>
  );
}
