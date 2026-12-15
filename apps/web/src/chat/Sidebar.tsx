import { useState } from "react";
import { LogOut, MoreHorizontal, PanelLeftClose, Pencil, Settings, SquarePen, Trash2 } from "lucide-react";
import { api, type Session } from "../lib/api";
import { navigate } from "../lib/router";
import { useApp } from "../lib/store";
import { cx } from "../components/ui";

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
                  if (active) navigate("/", { replace: true });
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

export function Sidebar({ activeId, onClose }: { activeId?: string; onClose(): void }) {
  const { sessions, me, report } = useApp();
  const groups: [string, Session[]][] = [];
  for (const s of sessions) {
    const label = groupLabel(s.updatedAt);
    const g = groups.find(([l]) => l === label);
    if (g) g[1].push(s);
    else groups.push([label, [s]]);
  }

  return (
    <div className="flex h-full w-64 flex-col bg-zinc-50 dark:bg-zinc-900">
      <div className="flex items-center justify-between px-3 pt-3 pb-2">
        <span className="px-1.5 text-[15px] font-semibold tracking-tight">karakuri</span>
        <button className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-200/60 md:hidden dark:hover:bg-zinc-800" onClick={onClose} aria-label="閉じる">
          <PanelLeftClose className="size-5" />
        </button>
      </div>
      <div className="px-3 pb-2">
        <button
          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-sm font-medium hover:bg-zinc-200/60 dark:hover:bg-zinc-800"
          onClick={() => {
            navigate("/");
            onClose();
          }}
        >
          <SquarePen className="size-4" /> 新しいチャット
        </button>
      </div>
      <nav className="flex-1 space-y-4 overflow-y-auto px-3 pb-3">
        {groups.map(([label, items]) => (
          <div key={label}>
            <div className="px-2.5 pb-1 text-xs font-medium text-zinc-500">{label}</div>
            <div className="space-y-0.5">
              {items.map((s) => (
                <SessionItem key={s.id} s={s} active={s.id === activeId} onNavigate={onClose} />
              ))}
            </div>
          </div>
        ))}
        {sessions.length === 0 && <p className="px-2.5 text-sm text-zinc-500">まだチャットはありません</p>}
      </nav>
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
    </div>
  );
}
