import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ExternalLink, Pencil, Quote, RefreshCw, Trash2, Undo2 } from "lucide-react";
import { api, type LongTermFact, type LongTermStatus } from "../lib/api";
import { navigate } from "../lib/router";
import { useApp } from "../lib/store";
import { Badge, Button, Card, EmptyState, Input, Textarea, cx } from "../components/ui";

const KINDS: Record<string, string> = { preference: "好み", profile: "プロフィール", decision: "決めたこと", relation: "人間関係", event: "出来事", procedure: "手順" };
const day = (iso: string) => new Date(iso).toLocaleDateString("ja-JP");
const ENDED: Record<Exclude<LongTermFact["status"], "current">, string> = { superseded: "置き換わった", expired: "期限切れ", forgotten: "忘れさせた" };

/** 長期記憶で覚えている事実の確認と修正（docs/long-term-memory.md 7 段目） */
export function LongTermTab() {
  const { report, toast } = useApp();
  const [status, setStatus] = useState<LongTermStatus>();
  const [state, setState] = useState<"current" | "past">("current");
  const [facts, setFacts] = useState<LongTermFact[]>();
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);

  // 切り替えが速いと、前の答えが後から届くことがある。最後に頼んだものだけを使う
  const latest = useRef(0);
  const load = useCallback(async () => {
    const n = ++latest.current;
    setBusy(true);
    try {
      const [s, f] = await Promise.all([api.longTermStatus(), api.longTermFacts(state)]);
      if (n !== latest.current) return;
      setStatus(s);
      setFacts(f);
    } catch (e) {
      if (n === latest.current) report(e);
    } finally {
      if (n === latest.current) setBusy(false);
    }
  }, [state, report]);
  useEffect(() => void load(), [load]);

  const act = async (fn: () => Promise<unknown>, done?: string) => {
    try {
      await fn();
      if (done) toast(done);
      await load();
      return true;
    } catch (e) {
      report(e);
      return false;
    }
  };

  // ユーザーについての事実を先に、Bot の仕事の事実は Bot ごとに
  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const shown = (facts ?? []).filter((f) => !q || f.text.toLowerCase().includes(q) || f.quote.toLowerCase().includes(q));
    const by = new Map<string, LongTermFact[]>();
    for (const f of shown) {
      const key = f.scope === "user" ? "ユーザーについて" : `Bot「${f.botName ?? f.agentId}」の仕事`;
      by.set(key, [...(by.get(key) ?? []), f]);
    }
    return [...by].sort(([a], [b]) => (a === "ユーザーについて" ? -1 : b === "ユーザーについて" ? 1 : a.localeCompare(b, "ja")));
  }, [facts, query]);

  if (status && !status.active && status.facts === 0 && state === "current" && facts?.length === 0) {
    return (
      <EmptyState title="長期記憶が登録されていません" action={<Button onClick={() => navigate("/settings/tools")}>道具を開く</Button>}>
        設定の「道具」で「長期記憶」を追加すると、過去の会話を探せるようになります。「記憶の整理に使うモデル」を選ぶと、会話から覚えた事実がここに並びます。
      </EmptyState>
    );
  }

  return (
    <div className="space-y-4">
      {status && (
        <div className="flex flex-wrap items-start justify-between gap-3">
          <p className="min-w-0 text-sm text-zinc-500">
            {status.active ? "" : "長期記憶は今止まっています。"}
            やりとり {status.runs} 件を索引に入れ、事実を {status.facts} 件覚えています。
            {status.ingest && status.pending > 0 && ` 取り込み待ちが ${status.pending} 件あります。`}
            {status.consolidatedOn && ` 最後の夜の整理は ${status.consolidatedOn} です。`}
            {!status.ingest && " 「記憶の整理に使うモデル」がないので、新しい事実は作りません。"}
          </p>
          <Button icon={<RefreshCw className="size-4" />} loading={busy} onClick={() => void load()}>
            再読み込み
          </Button>
        </div>
      )}

      {status?.profile && (
        <Card>
          <details className="p-4">
            <summary className="cursor-pointer text-sm font-medium">ユーザー像（{day(status.profile.at)} にまとめたもの）</summary>
            <p className="mt-2 text-sm leading-6 whitespace-pre-wrap text-zinc-700 [overflow-wrap:anywhere] dark:text-zinc-300">{status.profile.text}</p>
            <p className="mt-2 text-xs text-zinc-500">覚えている事実から毎晩まとめ直します。Bot は必要なときに読みます（システムプロンプトには入れません）。</p>
          </details>
        </Card>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-lg border border-zinc-200 p-0.5 text-sm dark:border-zinc-800" role="tablist">
          {(["current", "past"] as const).map((s) => (
            <button
              key={s}
              role="tab"
              aria-selected={state === s}
              className={cx("rounded-md px-3 py-1", state === s ? "bg-zinc-200/80 font-medium dark:bg-zinc-800" : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800/60")}
              onClick={() => setState(s)}
            >
              {s === "current" ? "今覚えていること" : "過去のもの"}
            </button>
          ))}
        </div>
        <Input className="!w-56" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="絞り込み" aria-label="絞り込み" />
      </div>

      {facts?.length === 0 && <p className="py-6 text-center text-sm text-zinc-500">{state === "current" ? "まだ覚えている事実はありません" : "過去のものはありません"}</p>}
      {groups.map(([title, list]) => (
        <section key={title}>
          <h3 className="mb-2 text-sm font-medium">
            {title} <span className="font-normal text-zinc-500">{list.length}</span>
          </h3>
          <ul className="divide-y divide-zinc-200 rounded-xl border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
            {list.map((f) => (
              <FactRow
                key={f.id}
                fact={f}
                onEdit={(text) => act(() => api.editLongTermFact(f.id, text))}
                onForget={() => confirm(`「${f.text}」を忘れさせますか？（「過去のもの」から戻せます）`) && void act(() => api.forgetLongTermFact(f.id), "忘れさせました")}
                onRestore={() => void act(() => api.restoreLongTermFact(f.id), "戻しました")}
              />
            ))}
          </ul>
        </section>
      ))}
      <p className="text-xs text-zinc-500">
        直した事実は、それより前の会話を根拠に書き換えられません。忘れさせた事実と同じ発言からは、もう事実を作りません。会話を消したり Bot の会話をリセットしたりすると、そこから覚えた事実も消えます。
      </p>
    </div>
  );
}

function FactRow({ fact: f, onEdit, onForget, onRestore }: { fact: LongTermFact; onEdit(text: string): Promise<boolean>; onForget(): void; onRestore(): void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(f.text);
  const [saving, setSaving] = useState(false);
  const [evidence, setEvidence] = useState(false);
  const link = f.source.link;

  if (editing) {
    return (
      <li className="space-y-2 p-3">
        <Textarea autoFocus rows={2} maxLength={150} value={text} onChange={(e) => setText(e.target.value)} aria-label="事実" />
        <div className="flex justify-end gap-2">
          <Button
            size="sm"
            onClick={() => {
              setText(f.text);
              setEditing(false);
            }}
          >
            キャンセル
          </Button>
          <Button
            size="sm"
            variant="primary"
            loading={saving}
            disabled={!text.trim() || text.trim() === f.text}
            onClick={async () => {
              setSaving(true);
              if (await onEdit(text.trim())) setEditing(false);
              setSaving(false);
            }}
          >
            保存
          </Button>
        </div>
      </li>
    );
  }

  return (
    <li className="p-3">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className={cx("text-sm leading-6 [overflow-wrap:anywhere]", f.status !== "current" && "text-zinc-500")}>{f.text}</p>
          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-zinc-500">
            <Badge>{KINDS[f.kind] ?? f.kind}</Badge>
            {f.confidence < 0.5 && <Badge tone="amber">推測</Badge>}
            {f.editedByUser && <Badge tone="blue">自分で書いた・直した</Badge>}
            {f.status !== "current" && <Badge tone={f.status === "forgotten" ? "red" : "zinc"}>{ENDED[f.status]}</Badge>}
            <span>
              {day(f.validFrom)} から{f.validUntil ? ` ${day(f.validUntil)} まで` : ""}
            </span>
            {f.recallCount > 0 && <span>· 思い出した {f.recallCount} 回</span>}
          </div>
          {f.replacedBy && <p className="mt-1 text-xs text-zinc-500 [overflow-wrap:anywhere]">→ {f.replacedBy.text}</p>}
          {evidence && (
            <div className="mt-2 rounded-lg bg-zinc-100 p-2 text-sm dark:bg-zinc-800/60">
              <p className="text-xs text-zinc-500">根拠：{f.source.place}</p>
              <blockquote className="mt-1 border-l-2 border-zinc-300 pl-2 whitespace-pre-wrap [overflow-wrap:anywhere] dark:border-zinc-600">{f.quote}</blockquote>
              {link && (
                <Button size="sm" variant="ghost" className="mt-1" icon={<ExternalLink className="size-3.5" />} onClick={() => navigate(link.kind === "bot" ? `/b/${encodeURIComponent(link.botId)}` : `/c/${encodeURIComponent(link.sessionId)}`)}>
                  会話を開く
                </Button>
              )}
            </div>
          )}
        </div>
        <Button size="sm" variant="ghost" aria-label="根拠" aria-pressed={evidence} icon={<Quote className="size-3.5" />} onClick={() => setEvidence((v) => !v)} />
        {f.status === "current" && (
          <>
            <Button size="sm" variant="ghost" aria-label="直す" icon={<Pencil className="size-3.5" />} onClick={() => setEditing(true)} />
            <Button size="sm" variant="danger" aria-label="忘れさせる" icon={<Trash2 className="size-3.5" />} onClick={onForget} />
          </>
        )}
        {f.status === "forgotten" && (
          <Button size="sm" variant="ghost" icon={<Undo2 className="size-3.5" />} onClick={onRestore}>
            戻す
          </Button>
        )}
      </div>
    </li>
  );
}
