import { useCallback, useEffect, useState } from "react";
import { History, Pencil, Plus, RefreshCw, Trash2, Undo2 } from "lucide-react";
import { api, type AgentProfile, type MemoryItem, type MemoryRevision } from "../lib/api";
import { useApp } from "../lib/store";
import { Badge, Button, Input, Modal, Textarea } from "../components/ui";

const TRIGGERS: Record<MemoryRevision["trigger"], string> = { auto: "自動", forced: "自動（会話が長いため）", manual: "手動", restore: "履歴から戻した" };
const when = (iso: string) => new Date(iso).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
/** 2026-12-17T10:00+09:00 → 2026-12-17 10:00 */
const dueText = (due: string) => due.slice(0, 16).replace("T", " ");

/** Bot が今やっていること（中期記憶）の確認と修正 */
export function MemoryPanel({ bot, onClose }: { bot: AgentProfile; onClose(): void }) {
  const { onEvent, report, toast } = useApp();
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
  }, [bot.id, report]);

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
      <p className="text-sm text-zinc-500">会話が長くなると、自動で整理されます。自分で編集した項目は、自動では書き換わりません。</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" icon={<Plus className="size-3.5" />} onClick={() => setEditing("new")}>
          追加
        </Button>
        <Button size="sm" loading={updating} icon={<RefreshCw className="size-3.5" />} onClick={() => void act(() => api.refreshMemory(bot.id))}>
          {updating ? "更新しています…" : "会話から今すぐ更新"}
        </Button>
        <Button size="sm" variant="ghost" icon={<History className="size-3.5" />} onClick={() => setHistory((h) => !h)}>
          {history ? "履歴を閉じる" : "更新の履歴"}
        </Button>
      </div>
      <ul className="divide-y divide-zinc-200 rounded-xl border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
        {editing === "new" && (
          <li className="p-3">
            <ItemForm onCancel={() => setEditing(null)} onSave={async (b) => void ((await act(() => api.addMemory(bot.id, { text: b.text, due: b.due ?? undefined }))) && setEditing(null))} />
          </li>
        )}
        {items?.map((i) => (
          <li key={i.id} className="p-3">
            {editing === i.id ? (
              <ItemForm initial={i} onCancel={() => setEditing(null)} onSave={async (b) => void ((await act(() => api.updateMemory(bot.id, i.id, b))) && setEditing(null))} />
            ) : (
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <p className="text-sm leading-6 whitespace-pre-wrap [overflow-wrap:anywhere]">{i.text}</p>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {i.due && <Badge tone="amber">期限 {dueText(i.due)}</Badge>}
                    {i.editedAt && <Badge>編集済み</Badge>}
                  </div>
                </div>
                <Button size="sm" variant="ghost" aria-label="編集" icon={<Pencil className="size-3.5" />} onClick={() => setEditing(i.id)} />
                <Button size="sm" variant="danger" aria-label="削除" icon={<Trash2 className="size-3.5" />} onClick={() => void act(() => api.deleteMemory(bot.id, i.id))} />
              </div>
            )}
          </li>
        ))}
        {items?.length === 0 && editing !== "new" && <li className="px-3 py-6 text-center text-sm text-zinc-500">まだありません</li>}
      </ul>
      {history && (
        <div>
          <h3 className="mb-2 text-sm font-medium">更新の履歴</h3>
          <ul className="space-y-1">
            {revisions.map((r) => (
              <li key={r.id} className="flex items-center gap-2 text-sm">
                <span className="shrink-0 tabular-nums text-zinc-500">{when(r.createdAt)}</span>
                <span className="min-w-0 flex-1 truncate" title={r.error}>
                  {TRIGGERS[r.trigger]} · {r.status === "failed" ? `失敗: ${r.error ?? ""}` : `${r.accepted.length} 件の変更`}
                </span>
                {r.status === "applied" && (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Undo2 className="size-3.5" />}
                    onClick={() => confirm(`この更新の前（${r.before.length} 件）の状態に戻しますか？`) && void act(() => api.restoreMemory(bot.id, r.id))}
                  >
                    この前に戻す
                  </Button>
                )}
              </li>
            ))}
            {revisions.length === 0 && <li className="text-sm text-zinc-500">まだありません</li>}
          </ul>
        </div>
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
    <div className="space-y-2">
      <Textarea autoFocus rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder="例: 年末の旅行の計画を立てている" aria-label="内容" />
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-zinc-500">期限（任意）</span>
        <Input type="date" className="!w-40" value={date} onChange={(e) => setDate(e.target.value)} aria-label="期限の日付" />
        <Input type="time" className="!w-28" value={time} disabled={!date} onChange={(e) => setTime(e.target.value)} aria-label="期限の時刻" />
        <div className="flex-1" />
        <Button size="sm" onClick={onCancel}>
          キャンセル
        </Button>
        <Button
          size="sm"
          variant="primary"
          loading={busy}
          disabled={!text.trim()}
          onClick={async () => {
            setBusy(true);
            await onSave({ text: text.trim(), due: date ? (time ? `${date}T${time}` : date) : null });
            setBusy(false);
          }}
        >
          保存
        </Button>
      </div>
    </div>
  );
}
