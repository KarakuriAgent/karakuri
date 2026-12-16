import { useState } from "react";
import { Bot, ChevronLeft, ChevronRight, CircleAlert, Folder, Loader2, LogOut, MoreHorizontal, OctagonX, PanelLeftClose, Pencil, Plus, Settings, SquarePen, Star, Trash2 } from "lucide-react";
import { api, type BotState, type BotView, type Session } from "../lib/api";
import { navigate } from "../lib/router";
import { useApp } from "../lib/store";
import { cx } from "../components/ui";
import { GroupForm } from "../bots/GroupForm";
import { AgentForm } from "../settings/AgentForm";

function groupLabel(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const startOfDay = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOfDay(now) - startOfDay(d)) / 86_400_000);
  if (days <= 0) return "今日";
  if (days === 1) return "昨日";
  if (days < 7) return "過去 7 日間";
  if (days < 30) return "過去 30 日間";
  return `${d.getFullYear()}年${d.getMonth() + 1}月`;
}

function SessionItem({ s, active, onNavigate }: { s: Session; active: boolean; onNavigate(): void }) {
  const { reloadSessions, report } = useApp();
  const [menu, setMenu] = useState(false);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(s.title ?? "");

  const save = async () => {
    setEditing(false);
    if (title.trim() && title !== s.title) {
      try {
        await api.updateSession(s.id, { title: title.trim() });
        await reloadSessions();
      } catch (e) {
        report(e);
      }
    }
  };

  if (editing) {
    return (
      <input
        autoFocus
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) save();
          if (e.key === "Escape") setEditing(false);
        }}
        className="w-full rounded-lg bg-white px-2.5 py-1.5 text-sm outline-none ring-2 ring-zinc-300 dark:bg-zinc-800 dark:ring-zinc-600"
      />
    );
  }

  return (
    <div className="group relative">
      <a
        href={`/c/${s.id}`}
        onClick={(e) => {
          e.preventDefault();
          navigate(`/c/${s.id}`);
          onNavigate();
        }}
        className={cx(
          "block truncate rounded-lg px-2.5 py-1.5 pr-8 text-sm",
          active ? "bg-zinc-200/80 font-medium dark:bg-zinc-800" : "text-zinc-700 hover:bg-zinc-200/50 dark:text-zinc-300 dark:hover:bg-zinc-800/60",
        )}
      >
        {s.title || "新しいチャット"}
      </a>
      <button
        className={cx(
          "absolute top-1/2 right-1 -translate-y-1/2 rounded-md p-1 text-zinc-500 hover:bg-zinc-300/60 dark:hover:bg-zinc-700",
          menu || active ? "opacity-100" : "opacity-0 group-hover:opacity-100",
        )}
        onClick={() => setMenu((m) => !m)}
        aria-label="メニュー"
      >
        <MoreHorizontal className="size-4" />
      </button>
      {menu && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setMenu(false)} />
          <div className="absolute top-8 right-0 z-20 w-36 overflow-hidden rounded-xl border border-zinc-200 bg-white py-1 text-sm shadow-lg dark:border-zinc-700 dark:bg-zinc-900">
            <button
              className="flex w-full items-center gap-2 px-3 py-1.5 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              onClick={() => {
                setMenu(false);
                setEditing(true);
              }}
            >
              <Pencil className="size-3.5" /> 名前を変更
            </button>
            <button
              className="flex w-full items-center gap-2 px-3 py-1.5 text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/50"
              onClick={async () => {
                setMenu(false);
                if (!confirm(`「${s.title || "新しいチャット"}」を削除しますか？`)) return;
                try {
                  await api.deleteSession(s.id);
                  await reloadSessions();
                  if (active) navigate("/new", { replace: true });
                } catch (e) {
                  report(e);
                }
              }}
            >
              <Trash2 className="size-3.5" /> 削除
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function BotItem({ bot, active, star, onNavigate }: { bot: BotView; active: boolean; star?: boolean; onNavigate(): void }) {
  const path = `/b/${encodeURIComponent(bot.id)}`;
  return (
    <a
      href={path}
      aria-current={active ? "page" : undefined}
      onClick={(e) => {
        e.preventDefault();
        navigate(path);
        onNavigate();
      }}
      className={cx(row, active ? "bg-zinc-200/80 font-medium dark:bg-zinc-800" : "text-zinc-700 hover:bg-zinc-200/50 dark:text-zinc-300 dark:hover:bg-zinc-800/60")}
    >
      {star ? <Star className="size-4 shrink-0 fill-amber-400 text-amber-400" /> : <Bot className="size-4 shrink-0 text-zinc-400" />}
      <span className="min-w-0 flex-1 truncate">{bot.name}</span>
      <StateMark states={[bot.state]} hideUnread={active} />
    </a>
  );
}

/** 実行中・失敗・新着の印。複数の Bot をまとめて表すこともある */
function StateMark({ states, hideUnread }: { states: BotState[]; hideUnread?: boolean }) {
  const unread = !hideUnread && states.some((s) => s.unread);
  const failed = unread && states.some((s) => s.unread && s.error);
  return (
    <>
      {states.some((s) => s.running || s.waiting > 0) && <Loader2 className="size-3.5 shrink-0 animate-spin text-zinc-400" aria-label="実行中" />}
      {failed ? (
        <CircleAlert className="size-3.5 shrink-0 text-red-500" aria-label="失敗" />
      ) : (
        unread && <span className="size-2 shrink-0 rounded-full bg-blue-500" role="img" aria-label="新着" />
      )}
    </>
  );
}

const row = "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm";
const hover = "hover:bg-zinc-200/60 dark:hover:bg-zinc-800";

export function Sidebar({
  sessionId,
  botId,
  groupId,
  onGroup,
  onClose,
}: {
  sessionId?: string;
  botId?: string;
  /** 開いているグループ。なければ最初のメニュー */
  groupId?: string;
  onGroup(id: string | undefined): void;
  onClose(): void;
}) {
  const { sessions, groups, bots, settings, me, report, toast } = useApp();
  const [form, setForm] = useState<"new-group" | "edit-group" | "new-bot" | null>(null);
  const group = groups.find((g) => g.id === groupId);
  const main = bots.find((b) => b.id === settings.mainBotId);
  const statesOf = (list: BotView[]) => list.filter((b) => b.id !== botId || !b.state.unread).map((b) => b.state);
  const busy = bots.some((b) => b.state.running || b.state.waiting > 0);

  const dates: [string, Session[]][] = [];
  for (const s of sessions) {
    const label = groupLabel(s.updatedAt);
    const g = dates.find(([l]) => l === label);
    if (g) g[1].push(s);
    else dates.push([label, [s]]);
  }

  return (
    <div className="flex h-full w-64 flex-col bg-zinc-50 dark:bg-zinc-900">
      <div className="flex items-center justify-between px-3 pt-3 pb-2">
        <span className="px-1.5 text-[15px] font-semibold tracking-tight">karakuri</span>
        <button className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-200/60 md:hidden dark:hover:bg-zinc-800" onClick={onClose} aria-label="閉じる">
          <PanelLeftClose className="size-5" />
        </button>
      </div>
      {group ? (
        <>
          <div className="px-3 pb-2">
            <button className={cx(row, hover, "text-zinc-600 dark:text-zinc-400")} onClick={() => onGroup(undefined)}>
              <ChevronLeft className="size-4 shrink-0" /> <span className="flex-1">戻る</span>
              <StateMark states={statesOf(bots.filter((b) => b.groupId !== group.id)).filter((s) => s.unread)} />
            </button>
          </div>
          <nav className="flex-1 overflow-y-auto px-3 pb-3" aria-label={group.name}>
            <div className="flex items-center justify-between pb-1 pl-2.5">
              <span className="truncate text-sm font-semibold">{group.name}</span>
              <button className={cx("rounded-md p-1.5 text-zinc-500", hover)} onClick={() => setForm("edit-group")} aria-label="グループを編集">
                <Pencil className="size-3.5" />
              </button>
            </div>
            <div className="space-y-0.5">
              {bots
                .filter((b) => b.groupId === group.id)
                .sort((a, b) => Number(b.id === main?.id) - Number(a.id === main?.id) || a.name.localeCompare(b.name, "ja"))
                .map((b) => (
                  <BotItem key={b.id} bot={b} star={b.id === main?.id} active={b.id === botId} onNavigate={onClose} />
                ))}
              <button className={cx(row, hover, "text-zinc-500")} onClick={() => setForm("new-bot")}>
                <Plus className="size-4 shrink-0" /> Bot を追加
              </button>
            </div>
          </nav>
        </>
      ) : (
        <>
          <div className="space-y-0.5 px-3 pb-2">
            <button
              className={cx(row, hover, "py-2 font-medium")}
              onClick={() => {
                navigate("/new");
                onClose();
              }}
            >
              <SquarePen className="size-4" /> 新しいチャット
            </button>
            {main ? (
              <BotItem bot={main} star active={main.id === botId} onNavigate={onClose} />
            ) : (
              <button
                className={cx(row, hover, "text-zinc-500")}
                onClick={() => {
                  navigate("/");
                  onClose();
                }}
              >
                <Star className="size-4 shrink-0" /> メインの Bot を設定
              </button>
            )}
          </div>
          <nav className="flex-1 space-y-4 overflow-y-auto px-3 pb-3">
            <div>
              <div className="flex items-center justify-between pb-0.5 pl-2.5">
                <span className="text-xs font-medium text-zinc-500">グループ</span>
                <button className={cx("rounded-md p-1.5 text-zinc-500", hover)} onClick={() => setForm("new-group")} aria-label="グループを作成">
                  <Plus className="size-3.5" />
                </button>
              </div>
              <div className="space-y-0.5">
                {groups.map((g) => (
                  <button key={g.id} className={cx(row, hover, "text-zinc-700 dark:text-zinc-300")} onClick={() => onGroup(g.id)}>
                    <Folder className="size-4 shrink-0 text-zinc-400" />
                    <span className="min-w-0 flex-1 truncate">{g.name}</span>
                    {/* メインの Bot の印は、上に固定した行に出ている */}
                    <StateMark states={statesOf(bots.filter((b) => b.groupId === g.id && b.id !== main?.id))} />
                    <ChevronRight className="size-4 shrink-0 text-zinc-400" />
                  </button>
                ))}
              </div>
            </div>
            <div className="space-y-3">
              <div className="px-2.5 text-xs font-medium text-zinc-500">チャット</div>
              {dates.map(([label, items]) => (
                <div key={label}>
                  <div className="px-2.5 pb-1 text-xs text-zinc-400">{label}</div>
                  <div className="space-y-0.5">
                    {items.map((s) => (
                      <SessionItem key={s.id} s={s} active={s.id === sessionId} onNavigate={onClose} />
                    ))}
                  </div>
                </div>
              ))}
              {sessions.length === 0 && <p className="px-2.5 text-sm text-zinc-500">まだチャットはありません</p>}
            </div>
          </nav>
        </>
      )}
      {busy && (
        <div className="px-3 pb-2">
          <button
            className={cx(row, hover, "text-red-600 dark:text-red-400")}
            onClick={async () => {
              if (!confirm("すべての Bot を止めますか？\n順番待ちのメッセージも取り消されます。")) return;
              try {
                const r = await api.abortAllBots();
                toast(`${r.aborted} 件を止め、${r.cancelled} 件を取り消しました`, "success");
              } catch (e) {
                report(e);
              }
            }}
          >
            <OctagonX className="size-4 shrink-0" /> すべての Bot を止める
          </button>
        </div>
      )}
      <div className="space-y-0.5 border-t border-zinc-200 p-3 dark:border-zinc-800">
        <button
          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-sm hover:bg-zinc-200/60 dark:hover:bg-zinc-800"
          onClick={() => {
            navigate("/settings");
            onClose();
          }}
        >
          <Settings className="size-4" /> 設定
        </button>
        <div className="flex items-center gap-2 px-2.5 py-1.5">
          <div className="flex size-7 shrink-0 items-center justify-center rounded-full bg-zinc-800 text-xs font-semibold text-white dark:bg-zinc-200 dark:text-zinc-900">
            {(me?.name ?? me?.email ?? "?").slice(0, 1).toUpperCase()}
          </div>
          <span className="min-w-0 flex-1 truncate text-sm text-zinc-600 dark:text-zinc-400">{me?.email}</span>
          <button
            className="rounded-md p-1 text-zinc-500 hover:bg-zinc-200/60 dark:hover:bg-zinc-800"
            title="ログアウト"
            onClick={async () => {
              try {
                await api.logout();
                location.href = "/auth/logged-out";
              } catch (e) {
                report(e);
              }
            }}
          >
            <LogOut className="size-4" />
          </button>
        </div>
      </div>
      {form === "new-group" && <GroupForm onClose={() => setForm(null)} onSaved={(g) => onGroup(g.id)} />}
      {form === "edit-group" && group && <GroupForm initial={group} onClose={() => setForm(null)} onDeleted={() => onGroup(undefined)} />}
      {form === "new-bot" && group && <AgentForm kind="bot" groupId={group.id} onClose={() => setForm(null)} />}
    </div>
  );
}
