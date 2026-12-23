import { useState } from "react";
import { ChevronLeft, ChevronRight, CircleAlert, Eye, EyeOff, Folder, Hand, Loader2, MoreHorizontal, OctagonX, Pencil, Puzzle, Search, Settings, SquarePen, SquarePlus, Star, Trash2 } from "lucide-react";
import { Avatar } from "../components/Avatar";
import { api, type BotState, type BotView, type Session } from "../lib/api";
import { botsAsking, groupLeads, groupMembers, hitPath, hitSpeaker, hitTime, visibleSessions, type ConversationHit } from "@karakuri/client";
import { useConversationSearch } from "@karakuri/client/react";
import { navigate } from "../lib/router";
import { useApp } from "../lib/store";
import { cx } from "../components/ui";
import { GroupForm } from "../bots/GroupForm";
import { AgentForm } from "../settings/AgentForm";

/** 会話の中身の検索結果。押すと、その発言の位置まで飛ぶ */
function HitItem({ h, onNavigate }: { h: ConversationHit; onNavigate(): void }) {
  const path = hitPath(h);
  return (
    <a
      href={path}
      onClick={(e) => {
        e.preventDefault();
        navigate(path);
        onNavigate();
      }}
      className="block rounded-xl px-3 py-2 text-zinc-700 hover:bg-zinc-200/50 dark:text-zinc-300 dark:hover:bg-zinc-800/60"
    >
      <div className="flex items-baseline gap-2 text-xs text-zinc-500">
        <span className="min-w-0 truncate">{h.title}</span>
        <span className="ml-auto shrink-0">{hitTime(h)}</span>
      </div>
      <div className="mt-0.5 line-clamp-2 text-[13px] leading-snug [overflow-wrap:anywhere]">
        <span className="text-zinc-500">{hitSpeaker(h)}：</span>
        {h.snippet}
      </div>
    </a>
  );
}

function SessionItem({ s, active, onNavigate }: { s: Session; active: boolean; onNavigate(): void }) {
  const { reloadSessions, report, approvals, questions } = useApp();
  const asking = [...approvals, ...questions].some((a) => a.sessionId === s.id);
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
          "block truncate rounded-xl px-3 py-2.5 pr-9 text-[15px] md:py-2 md:text-sm",
          active ? "bg-zinc-300/70 font-medium dark:bg-[#262626]" : "text-zinc-700 hover:bg-zinc-200/50 dark:text-zinc-300 dark:hover:bg-zinc-800/60",
        )}
      >
        {asking && <Asking className="mr-2 inline align-[-2px]" />}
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
              className="flex w-full items-center gap-2 px-3 py-1.5 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              onClick={async () => {
                setMenu(false);
                try {
                  await api.updateSession(s.id, { nsfw: !s.nsfw });
                  await reloadSessions();
                } catch (e) {
                  report(e);
                }
              }}
            >
              {s.nsfw ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />} {s.nsfw ? "NSFW を解除" : "NSFW にする"}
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

const Asking = ({ className }: { className?: string }) => <Hand className={cx("size-3.5 shrink-0 text-amber-500", className)} aria-label="返事待ち" />;

function BotItem({ bot, active, star, note, onNavigate }: { bot: BotView; active: boolean; star?: boolean; note?: string; onNavigate(): void }) {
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
      className={cx(row, active ? "bg-zinc-300/70 font-medium dark:bg-[#262626]" : "text-zinc-700 hover:bg-zinc-200/50 dark:text-zinc-300 dark:hover:bg-zinc-800/60")}
    >
      <Avatar agent={bot} working={bot.state.running} className="size-7 text-xs" />
      <span className="min-w-0 flex-1 truncate">{bot.name}</span>
      {note && <span className="max-w-[40%] shrink-0 truncate text-xs font-normal text-zinc-500">{note}</span>}
      {star && <Star className="size-3.5 shrink-0 fill-amber-400 text-amber-400" aria-label="メイン" />}
      <StateMark bots={[bot]} hideUnread={active} />
    </a>
  );
}

/** 実行中・失敗・新着の印。複数の Bot をまとめて表すこともある */
function StateMark({ bots, hideUnread }: { bots: BotView[]; hideUnread?: boolean }) {
  const { approvals, questions } = useApp();
  const states: BotState[] = bots.map((b) => b.state);
  const asking = botsAsking(bots, [...approvals, ...questions]);
  const unread = !hideUnread && states.some((s) => s.unread);
  const failed = unread && states.some((s) => s.unread && s.error);
  return (
    <>
      {asking ? <Asking /> : states.some((s) => s.running || s.waiting > 0) && <Loader2 className="size-3.5 shrink-0 animate-spin text-zinc-400" aria-label="実行中" />}
      {failed ? (
        <CircleAlert className="size-3.5 shrink-0 text-red-500" aria-label="失敗" />
      ) : (
        unread && <span className="size-2 shrink-0 rounded-full bg-blue-500" role="img" aria-label="新着" />
      )}
    </>
  );
}

const row = "flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[15px] md:py-2 md:text-sm";
const heading = "px-3 pb-1 text-xs font-medium text-zinc-500";
const round = "flex size-11 shrink-0 items-center justify-center rounded-full bg-zinc-300/60 hover:bg-zinc-300 dark:bg-[#3a3a3a] dark:hover:bg-[#4a4a4a]";
const line = "mx-3 my-4 border-zinc-300 dark:border-zinc-800";
const hover = "hover:bg-zinc-200/60 dark:hover:bg-zinc-800";

export function Sidebar({
  sessionId,
  botId,
  pluginPage,
  groupId,
  onGroup,
  onClose,
}: {
  sessionId?: string;
  botId?: string;
  pluginPage?: { pluginId: string; pageId: string };
  /** 開いているグループ。なければ最初のメニュー */
  groupId?: string;
  onGroup(id: string | undefined): void;
  onClose(): void;
}) {
  const { sessions: allSessions, showNsfw, setShowNsfw, groups, bots, plugins, settings, report, toast } = useApp();
  const sessions = visibleSessions(allSessions, showNsfw);
  const pluginPages = plugins.plugins.flatMap((p) =>
    (p.ui?.pages ?? [])
      .filter((pg) => pg.placement === "sidebar" && (pg.kind === "parts" || p.uiEntries?.pages?.[pg.id]))
      .map((pg) => ({ pluginId: p.id, pluginName: p.name, ...pg })),
  );
  const [query, setQuery] = useState("");
  const [form, setForm] = useState<"new-group" | "edit-group" | "new-bot" | null>(null);
  const group = groups.find((g) => g.id === groupId);
  const main = bots.find((b) => b.id === settings.mainBotId);
  const leads = groupLeads(groups, bots);
  /** 最初のメニューの上に出している Bot。グループの行の印には重ねて出さない */
  const pinned = new Set([main?.id, ...leads.map((l) => l.bot.id)]);
  /** 開いている Bot の新着は数えない */
  const marked = (list: BotView[]) => list.map((b) => (b.id === botId ? { ...b, state: { ...b.state, unread: false } } : b));
  const busy = bots.some((b) => b.state.running || b.state.waiting > 0);

  const q = query.trim().toLowerCase();
  const hit = (text?: string) => !!text?.toLowerCase().includes(q);
  const go = (path: string) => {
    navigate(path);
    onClose();
  };
  const sessionList = (list: Session[]) => (
    <div className="space-y-0.5">
      {list.map((s) => (
        <SessionItem key={s.id} s={s} active={s.id === sessionId} onNavigate={onClose} />
      ))}
    </div>
  );
  const foundBots = q ? bots.filter((b) => hit(b.name) || hit(b.description)) : [];
  const foundSessions = q ? sessions.filter((s) => hit(s.title || "新しいチャット")) : [];
  const found = useConversationSearch(query, showNsfw);

  return (
    <div className="flex h-full flex-col bg-zinc-200 pt-[env(safe-area-inset-top)] md:bg-zinc-100 dark:bg-black md:dark:bg-[#0f0f0f]">
      {q ? (
        <nav className="flex-1 space-y-4 overflow-y-auto px-3 py-5" aria-label="検索結果">
          {foundBots.length > 0 && (
            <div className="space-y-0.5">
              <div className={heading}>Bot</div>
              {foundBots.map((b) => (
                <BotItem key={b.id} bot={b} star={b.id === main?.id} active={b.id === botId} onNavigate={onClose} />
              ))}
            </div>
          )}
          {foundSessions.length > 0 && (
            <div>
              <div className={heading}>チャット</div>
              {sessionList(foundSessions)}
            </div>
          )}
          {found.hits.length > 0 && (
            <div className="space-y-0.5">
              <div className={heading}>会話の中身</div>
              {found.hits.map((h) => (
                <HitItem key={h.messageId} h={h} onNavigate={onClose} />
              ))}
            </div>
          )}
          {found.loading && !found.hits.length && (
            <p className="flex items-center gap-2 px-3 text-sm text-zinc-500">
              <Loader2 className="size-3.5 animate-spin" /> 会話の中身を探しています
            </p>
          )}
          {found.error && <p className="px-3 text-sm text-red-600 dark:text-red-400">{found.error}</p>}
          {!foundBots.length && !foundSessions.length && !found.hits.length && !found.loading && !found.error && <p className="px-3 text-sm text-zinc-500">見つかりませんでした</p>}
        </nav>
      ) : group ? (
        <>
          <div className="px-3 pt-4">
            <button className={cx(row, hover, "text-zinc-600 dark:text-zinc-400")} onClick={() => onGroup(undefined)}>
              <ChevronLeft className="size-5 shrink-0" /> <span className="flex-1">戻る</span>
              <StateMark bots={marked(bots.filter((b) => b.groupId !== group.id)).map((b) => ({ ...b, state: { ...b.state, running: false, waiting: 0 } }))} />
            </button>
          </div>
          <nav className="flex-1 overflow-y-auto px-3 pb-3" aria-label={group.name}>
            <div className="flex items-center justify-between py-3 pl-3">
              <h2 className="truncate text-xl font-bold">{group.name}</h2>
              <button className={cx("rounded-full p-2.5 text-zinc-500", hover)} onClick={() => setForm("edit-group")} aria-label="グループを編集">
                <Pencil className="size-4" />
              </button>
            </div>
            <div className="space-y-0.5">
              {groupMembers(group, bots, main?.id).map((b) => (
                <BotItem key={b.id} bot={b} star={b.id === main?.id} active={b.id === botId} onNavigate={onClose} />
              ))}
              <button className={cx(row, hover, "text-zinc-500")} onClick={() => setForm("new-bot")}>
                <SquarePlus className="mx-1 size-5 shrink-0" /> Bot を追加
              </button>
            </div>
          </nav>
        </>
      ) : (
        <nav className="flex-1 overflow-y-auto px-3 pb-3">
          <h1 className="truncate px-3 pt-6 pb-5 text-2xl font-bold">karakuri</h1>
          <div className="space-y-0.5">
            {main ? (
              <BotItem bot={main} star active={main.id === botId} onNavigate={onClose} />
            ) : (
              <button className={cx(row, hover, "text-zinc-500")} onClick={() => go("/")}>
                <Star className="mx-1 size-5 shrink-0" /> メインの Bot を設定
              </button>
            )}
            {leads.map(({ group: g, bot }) => (
              <BotItem key={bot.id} bot={bot} note={g.name} active={bot.id === botId} onNavigate={onClose} />
            ))}
          </div>
          <hr className={line} />
          <div className={heading}>グループ</div>
          <div className="space-y-0.5">
            {groups.map((g) => (
              <button key={g.id} className={cx(row, hover)} onClick={() => onGroup(g.id)}>
                <Folder className="mx-1 size-5 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{g.name}</span>
                {/* メインと代表の Bot の印は、上の行に出ている */}
                <StateMark bots={marked(bots.filter((b) => b.groupId === g.id && !pinned.has(b.id)))} />
                <ChevronRight className="size-4 shrink-0 text-zinc-400" />
              </button>
            ))}
            <button className={cx(row, hover, "text-zinc-500")} onClick={() => setForm("new-group")}>
              <SquarePlus className="mx-1 size-5 shrink-0" /> グループを作成
            </button>
          </div>
          {pluginPages.length > 0 && (
            <>
              <hr className={line} />
              <div className={heading}>拡張</div>
              <div className="space-y-0.5">
                {pluginPages.map((pg) => {
                  const path = `/p/${encodeURIComponent(pg.pluginId)}/${encodeURIComponent(pg.id)}`;
                  const active = pluginPage?.pluginId === pg.pluginId && pluginPage?.pageId === pg.id;
                  return (
                    <a
                      key={`${pg.pluginId}:${pg.id}`}
                      href={path}
                      aria-current={active ? "page" : undefined}
                      onClick={(e) => {
                        e.preventDefault();
                        go(path);
                      }}
                      className={cx(
                        row,
                        active ? "bg-zinc-300/70 font-medium dark:bg-[#262626]" : "text-zinc-700 hover:bg-zinc-200/50 dark:text-zinc-300 dark:hover:bg-zinc-800/60",
                      )}
                    >
                      <Puzzle className="mx-1 size-5 shrink-0" />
                      <span className="min-w-0 flex-1 truncate">{pg.label}</span>
                    </a>
                  );
                })}
              </div>
            </>
          )}
          <hr className={line} />
          <div className="flex items-center justify-between pr-1">
            <div className={heading}>チャット</div>
            <button
              className={cx(
                "-mt-1 flex items-center gap-1 rounded-full px-2 py-0.5 text-xs",
                showNsfw ? "bg-amber-200 text-amber-900 dark:bg-amber-900/60 dark:text-amber-200" : cx("text-zinc-500", hover),
              )}
              onClick={() => setShowNsfw(!showNsfw)}
              aria-pressed={showNsfw}
              title={showNsfw ? "NSFW のチャットを隠す" : "NSFW のチャットも表示する"}
            >
              {showNsfw ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />} NSFW
            </button>
          </div>
          {sessionList(sessions)}
          {sessions.length === 0 && <p className="px-3 py-1 text-sm text-zinc-500">まだチャットはありません</p>}
        </nav>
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
      <div className="flex items-center gap-2 px-3 pt-2 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <button className={round} onClick={() => go("/settings")} aria-label="設定" title="設定">
          <Settings className="size-5" />
        </button>
        <label className="flex h-11 min-w-0 flex-1 items-center gap-2 rounded-full bg-zinc-300/60 px-4 dark:bg-[#3a3a3a]">
          <Search className="size-4 shrink-0 text-zinc-500 dark:text-zinc-400" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="検索"
            aria-label="Bot とチャットを検索"
            className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-zinc-500 md:text-sm dark:placeholder:text-zinc-400"
          />
        </label>
        <button className={round} onClick={() => go("/new")} aria-label="新しいチャット" title="新しいチャット">
          <SquarePen className="size-5" />
        </button>
      </div>
      {form === "new-group" && <GroupForm onClose={() => setForm(null)} onSaved={(g) => onGroup(g.id)} />}
      {form === "edit-group" && group && <GroupForm initial={group} onClose={() => setForm(null)} onDeleted={() => onGroup(undefined)} />}
      {form === "new-bot" && group && <AgentForm kind="bot" groupId={group.id} onClose={() => setForm(null)} />}
    </div>
  );
}
