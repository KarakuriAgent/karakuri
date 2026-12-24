// 道具が作ったファイル。画像はその場で見せ、押すと元の大きさで開く。ほかは受け取って、共有か別のアプリで開く
import { useState } from "react";
import { ActivityIndicator, Image, Modal as RNModal, Pressable, StyleSheet, Text, View } from "react-native";
import { Directory, File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { Download, FileIcon, X } from "lucide-react-native";
import { fileSize, type ToolCallView } from "@karakuri/client";
import { useApp } from "@karakuri/client/react";
import { useSession } from "../session";
import { useTheme } from "../ui/theme";

type ToolFile = NonNullable<ToolCallView["files"]>[number] & { size?: number };

const IMAGES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

function useFileUrl() {
  const { session } = useSession();
  return {
    url: (id: string) => `${session?.server ?? ""}/v1/tool-files/${encodeURIComponent(id)}`,
    headers: { authorization: `Bearer ${session?.token ?? ""}` },
  };
}

/** 端末に受け取ってから、共有の画面を出す（保存も、別のアプリで開くのもここから） */
function useShare() {
  const { url, headers } = useFileUrl();
  const { report, toast } = useApp();
  const [busy, setBusy] = useState<string>();
  const share = async (f: ToolFile) => {
    setBusy(f.id);
    try {
      const dir = new Directory(Paths.cache, "tool-files", f.id);
      dir.create({ intermediates: true, idempotent: true });
      const file = await File.downloadFileAsync(`${url(f.id)}?download`, new File(dir, f.name.replace(/[/\\]/g, "_") || "file"), { headers, idempotent: true });
      if (!(await Sharing.isAvailableAsync())) return toast("この端末では共有できません", "error");
      await Sharing.shareAsync(file.uri, { mimeType: f.mimeType, dialogTitle: f.name });
    } catch (e) {
      report(e);
    } finally {
      setBusy(undefined);
    }
  };
  return { busy, share };
}

function ToolImage({ file: f, busy, onShare }: { file: ToolFile; busy: boolean; onShare(): void }) {
  const t = useTheme();
  const { url, headers } = useFileUrl();
  const [open, setOpen] = useState(false);
  const [ratio, setRatio] = useState(1);
  const source = { uri: url(f.id), headers };
  return (
    <View style={s.figure}>
      <Pressable onPress={() => setOpen(true)} accessibilityLabel={f.name}>
        <Image
          source={source}
          onLoad={(e) => {
            const { width, height } = e.nativeEvent.source;
            if (width && height) setRatio(width / height);
          }}
          style={[s.image, { aspectRatio: ratio, borderColor: t.cardBorder }]}
          resizeMode="contain"
        />
      </Pressable>
      <Pressable onPress={onShare} disabled={busy} style={s.save} accessibilityLabel={`${f.name} を保存`} hitSlop={6}>
        {busy ? <ActivityIndicator size="small" color="#fff" /> : <Download size={16} color="#fff" />}
      </Pressable>
      <RNModal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)} statusBarTranslucent>
        <Pressable style={s.viewer} onPress={() => setOpen(false)} accessibilityLabel="閉じる">
          <Image source={source} style={s.full} resizeMode="contain" />
          <View style={s.viewerBar}>
            <Pressable onPress={onShare} disabled={busy} hitSlop={10} accessibilityLabel={`${f.name} を保存`}>
              {busy ? <ActivityIndicator size="small" color="#fff" /> : <Download size={22} color="#fff" />}
            </Pressable>
            <Pressable onPress={() => setOpen(false)} hitSlop={10} accessibilityLabel="閉じる">
              <X size={22} color="#fff" />
            </Pressable>
          </View>
        </Pressable>
      </RNModal>
    </View>
  );
}

export function ToolFiles({ files }: { files: ToolFile[] }) {
  const t = useTheme();
  const { busy, share } = useShare();
  return (
    <View style={s.wrap}>
      {files.map((f) =>
        IMAGES.has(f.mimeType) ? (
          <ToolImage key={f.id} file={f} busy={busy === f.id} onShare={() => void share(f)} />
        ) : (
          <Pressable key={f.id} onPress={() => void share(f)} disabled={busy === f.id} style={({ pressed }) => [s.chip, { borderColor: t.cardBorder, backgroundColor: pressed ? t.hover : "transparent" }]}>
            {busy === f.id ? <ActivityIndicator size="small" /> : <FileIcon size={14} color={t.text} />}
            <Text style={{ color: t.text, fontSize: 13, flexShrink: 1 }}>{f.name}</Text>
            {f.size !== undefined ? <Text style={{ color: t.subtle, fontSize: 12 }}>{fileSize(f.size)}</Text> : null}
          </Pressable>
        ),
      )}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  figure: { width: "100%", position: "relative" },
  image: { width: "100%", maxHeight: 384, borderRadius: 12, borderWidth: 1 },
  save: { position: "absolute", top: 8, right: 8, borderRadius: 8, padding: 6, backgroundColor: "rgba(0,0,0,0.5)" },
  chip: { flexDirection: "row", alignItems: "center", gap: 6, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8 },
  viewer: { flex: 1, backgroundColor: "rgba(0,0,0,0.92)", justifyContent: "center" },
  full: { width: "100%", height: "100%" },
  viewerBar: { position: "absolute", top: 48, right: 16, flexDirection: "row", gap: 24 },
});
