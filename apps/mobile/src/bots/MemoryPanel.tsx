// Web の bots/MemoryPanel.tsx を移したもの
import { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";
import { History, Pencil, Plus, RefreshCw, Trash2, Undo2 } from "lucide-react-native";
import type { AgentProfile, MemoryItem, MemoryRevision } from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { Badge, Button, confirmAsk, Hint, Input, Modal, Rows, Textarea, Txt } from "../ui/kit";
import { useTheme } from "../ui/theme";

const TRIGGERS: Record<MemoryRevision["trigger"], string> = { auto: "自動", forced: "自動（会話が長いため）", manual: "手動", restore: "履歴から戻した" };
const when = (iso: string) => new Date(iso).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
/** 2026-12-17T10:00+09:00 → 2026-12-17 10:00 */
const dueText = (due: string) => due.slice(0, 16).replace("T", " ");

/** Bot が今やっていること（中期記憶）の確認と修正 */
export function MemoryPanel({ bot, onClose }: { bot: AgentProfile; onClose(): void }) {
  const { api } = useClient();
  const { onEvent, report, toast } = useApp();
  const t = useTheme();
  const [items, setItems] = useState<MemoryItem[]>();
  const [revisions, setRevisions] = useState<MemoryRevision[]>([]);
  const [editing, setEditing] = useState<string | null>(null); // 項目の ID か "new"
  const [history, setHistory] = useState(false);
  const [updating, setUpdating] = useState(false);

  const load = useCallback(async () => {
    try {
      const [i, r] = await Promise.all([api.memory(bot.id), api.memoryRevisions(bot.id)]);
      setItems(i);
      setRevisions(r);
    } catch (e) {
      report(e);
    }
  }, [api, bot.id, report]);

  useEffect(() => {
    void load();
    return onEvent((e) => {
      if (e === "ready") {
        setUpdating(false);
        return void load();
      }
      if (e.agentId !== bot.id) return;
      if (e.event.type === "memory.updating") setUpdating(true);
      if (e.event.type === "memory.updated" || e.event.type === "memory.failed") {
        setUpdating(false);
        if (e.event.type === "memory.failed") toast(`記憶を更新できませんでした: ${e.event.error}`, "error");
        void load();
      }
    });
  }, [bot.id, load, onEvent, toast]);

  const act = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      await load();
      return true;
    } catch (e) {
      report(e);
      return false;
    }
  };

  return (
    <Modal open wide onClose={onClose} title={`${bot.name} が今やっていること`}>
      <Hint>会話が長くなると、自動で整理されます。自分で編集した項目は、自動では書き換わりません。</Hint>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Button size="sm" icon={Plus} onPress={() => setEditing("new")}>
          追加
        </Button>
        <Button size="sm" loading={updating} icon={RefreshCw} onPress={() => void act(() => api.refreshMemory(bot.id))}>
          {updating ? "更新しています…" : "会話から今すぐ更新"}
        </Button>
        <Button size="sm" variant="ghost" icon={History} onPress={() => setHistory((h) => !h)}>
          {history ? "履歴を閉じる" : "更新の履歴"}
        </Button>
      </View>
      <Rows>
        {editing === "new" && (
          <View style={{ padding: 12 }}>
            <ItemForm onCancel={() => setEditing(null)} onSave={async (b) => void ((await act(() => api.addMemory(bot.id, { text: b.text, due: b.due ?? undefined }))) && setEditing(null))} />
          </View>
        )}
        {items?.map((i) => (
          <View key={i.id} style={{ padding: 12 }}>
            {editing === i.id ? (
              <ItemForm initial={i} onCancel={() => setEditing(null)} onSave={async (b) => void ((await act(() => api.updateMemory(bot.id, i.id, b))) && setEditing(null))} />
            ) : (
              <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
                <View style={{ flex: 1, gap: 4 }}>
                  <Text selectable style={{ fontSize: 14, lineHeight: 24, color: t.text }}>
                    {i.text}
                  </Text>
                  {(i.due || i.editedAt) && (
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      {i.due && <Badge tone="amber">期限 {dueText(i.due)}</Badge>}
                      {i.editedAt && <Badge>編集済み</Badge>}
                    </View>
                  )}
                </View>
                <Button size="sm" variant="ghost" accessibilityLabel="編集" icon={Pencil} onPress={() => setEditing(i.id)} />
                <Button size="sm" variant="danger" accessibilityLabel="削除" icon={Trash2} onPress={() => void act(() => api.deleteMemory(bot.id, i.id))} />
              </View>
            )}
          </View>
        ))}
        {items?.length === 0 && editing !== "new" && <Hint style={{ paddingHorizontal: 12, paddingVertical: 24, textAlign: "center" }}>まだありません</Hint>}
      </Rows>
      {history && (
        <View style={{ gap: 8 }}>
          <Txt style={{ fontWeight: "500" }}>更新の履歴</Txt>
          <View style={{ gap: 4 }}>
            {revisions.map((r) => (
              <View key={r.id} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Text style={{ fontSize: 14, color: t.muted, fontVariant: ["tabular-nums"] }}>{when(r.createdAt)}</Text>
                <Txt numberOfLines={2} style={{ flex: 1 }}>
                  {TRIGGERS[r.trigger]} · {r.status === "failed" ? `失敗: ${r.error ?? ""}` : `${r.accepted.length} 件の変更`}
                </Txt>
                {r.status === "applied" && (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={Undo2}
                    onPress={async () => {
                      if (await confirmAsk(`この更新の前（${r.before.length} 件）の状態に戻しますか？`, { ok: "戻す" })) void act(() => api.restoreMemory(bot.id, r.id));
                    }}
                  >
                    この前に戻す
                  </Button>
                )}
              </View>
            ))}
            {revisions.length === 0 && <Hint>まだありません</Hint>}
          </View>
        </View>
      )}
    </Modal>
  );
}

function ItemForm({ initial, onSave, onCancel }: { initial?: MemoryItem; onSave(b: { text: string; due: string | null }): Promise<void>; onCancel(): void }) {
  const [text, setText] = useState(initial?.text ?? "");
  const [date, setDate] = useState(initial?.due?.slice(0, 10) ?? "");
  const [time, setTime] = useState(initial?.due?.slice(11, 16) ?? "");
  const [busy, setBusy] = useState(false);
  return (
    <View style={{ gap: 8 }}>
      <Textarea autoFocus rows={2} value={text} onChangeText={setText} placeholder="例: 年末の旅行の計画を立てている" accessibilityLabel="内容" />
      {/* 日付と時刻の選び方は端末ごとに違うので、文字で書く */}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <Hint>期限（任意）</Hint>
        <Input style={{ width: 130 }} value={date} onChangeText={setDate} placeholder="2026-12-31" keyboardType="numbers-and-punctuation" accessibilityLabel="期限の日付" />
        <Input style={{ width: 90 }} value={time} editable={!!date} onChangeText={setTime} placeholder="10:00" keyboardType="numbers-and-punctuation" accessibilityLabel="期限の時刻" />
      </View>
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
        <Button size="sm" onPress={onCancel}>
          キャンセル
        </Button>
        <Button
          size="sm"
          variant="primary"
          loading={busy}
          disabled={!text.trim()}
          onPress={async () => {
            setBusy(true);
            await onSave({ text: text.trim(), due: date ? (time ? `${date}T${time}` : date) : null });
            setBusy(false);
          }}
        >
          保存
        </Button>
      </View>
    </View>
  );
}
