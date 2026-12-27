import { createContext, Fragment, lazy, Suspense, useContext, useEffect, useId, useRef, useState } from "react";
import { Ban, Check, ChevronRight, CircleSlash, FolderOpen, Hand, Loader2, MessageCircleQuestion, X } from "lucide-react";
import { api, ApiError, type ChatMessage, type ToolApproval } from "../lib/api";
import { useApp } from "../lib/store";
import { Button, cx, Input } from "../components/ui";
import { QuestionCard } from "./QuestionCard";
import { argsSummary, askedView, commandOf, showArgs, skillOf, workspaceFileOf, type ToolCallView } from "@karakuri/client";
import { WorkspaceContext } from "../bots/FilesPanel";

const textOf = (parts: ChatMessage["parts"] = []) => parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n");
const pre = "max-h-80 overflow-auto rounded-lg bg-zinc-50 p-3 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere] dark:bg-zinc-900";

const MARKS: Record<NonNullable<ToolCallView["approval"]>["status"], string> = {
  approved: "許可済み",
  denied: "拒否",
  questioned: "質問のため見送り",
  expired: "期限切れ",
  cancelled: "取り消し",
  blocked: "禁止",
  "auto-approved": "自動で許可",
  "auto-denied": "自動で拒否",
};

/** 「AI に質問」を押したとき。会話の画面が、入力欄を質問用に切り替える */
export const AskContext = createContext<((approval: ToolApproval) => void) | undefined>(undefined);

/** 音声通話中かどうか。通話中は「今後も」を出さず、承認か拒否だけにする */
export const InCallContext = createContext(false);

const RESULT = { approve: "許可", deny: "拒否" } as const;

/** 許可か拒否を選ぶ。キーだけで許可されないよう、最初にフォーカスしない */
function Decision({ approval }: { approval: ToolApproval }) {
  const { report, toast, reloadApprovals, reloadConfig } = useApp();
  const canAsk = useContext(AskContext);
  // プラグインからの呼び出しは、この会話の AI が決めたものではない
  const ask = approval.source ? undefined : canAsk;
  const radios = useId();
  const [busy, setBusy] = useState<"approve" | "deny" | null>(null);
  const [note, setNote] = useState<string>();
  /** 「今後」を押した後の、登録する内容の選択 */
  const [always, setAlways] = useState<{ decision: "approve" | "deny"; index: number }>();
  const inCall = useContext(InCallContext);
  const options = !inCall && approval.remember ? approval.remember : { allow: [], deny: [] };

  const decide = async (decision: "approve" | "deny", remember?: number) => {
    setBusy(decision);
    try {
      const reason = decision === "deny" ? note?.trim() : "";
      const r = await api.decideApproval(approval.id, decision, { ...(reason ? { note: reason } : {}), ...(remember === undefined ? {} : { remember }) });
      if (r.remembered) toast(`今後も${RESULT[decision]}します：${r.remembered}`, "success");
      if (r.rememberError) toast(`今回だけ${RESULT[decision]}しました。登録できませんでした：${r.rememberError}`, "error");
      if (remember !== undefined) await reloadConfig().catch(report); // 編集画面に、登録した内容を出す
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) toast(e.message);
      else report(e);
      setBusy(null);
    }
    await reloadApprovals().catch(report);
  };

  if (always) {
    const list = options[always.decision === "approve" ? "allow" : "deny"];
    return (
      <fieldset className="space-y-2">
        <legend className="mb-1.5 text-xs text-zinc-500">{approval.source ? `${approval.source.name} の呼び出し` : "この Bot "}では、次から聞かずに{RESULT[always.decision]}するもの</legend>
        {list.map((o, i) => (
          <label key={i} className="flex items-start gap-2 [overflow-wrap:anywhere]">
            <input type="radio" name={radios} className="mt-0.5 size-4 shrink-0 accent-zinc-900 dark:accent-zinc-100" checked={always.index === i} onChange={() => setAlways({ ...always, index: i })} />
            {o.label}
          </label>
        ))}
        <div className="flex flex-wrap gap-2 pt-1">
          <Button size="sm" disabled={!!busy} onClick={() => setAlways(undefined)}>
            戻る
          </Button>
          <Button size="sm" variant="primary" loading={!!busy} onClick={() => void decide(always.decision, always.index)}>
            {always.decision === "approve" ? "登録して、許可して実行" : "登録して拒否"}
          </Button>
        </div>
      </fieldset>
    );
  }

  return (
    <div className="space-y-2">
      {note !== undefined && <Input value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} placeholder={`拒否の理由（${approval.source?.name ?? "Bot"} に伝えます）`} aria-label="拒否の理由" />}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" loading={busy === "deny"} disabled={!!busy} onClick={() => void decide("deny")}>
          拒否
        </Button>
        {options.deny.length > 0 && (
          <Button size="sm" disabled={!!busy} onClick={() => setAlways({ decision: "deny", index: 0 })}>
            今後も拒否…
          </Button>
        )}
        <Button size="sm" variant="primary" loading={busy === "approve"} disabled={!!busy} onClick={() => void decide("approve")}>
          許可して実行
        </Button>
        {options.allow.length > 0 && (
          <Button size="sm" disabled={!!busy} onClick={() => setAlways({ decision: "approve", index: 0 })}>
            今後も許可…
          </Button>
        )}
        {ask && (
          <Button size="sm" icon={<MessageCircleQuestion className="size-3.5" />} disabled={!!busy} onClick={() => ask(approval)}>
            AI に質問
          </Button>
        )}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-zinc-500">
        {note === undefined && (
          <button className="hover:underline" onClick={() => setNote("")}>
            理由を添えて拒否
          </button>
        )}
        {!inCall && approval.remember && !options.allow.length && <span>条件で承認が必要になっているため、今後の許可は設定から変えてください</span>}
      </div>
    </div>
  );
}

/** AI の要約。実行する内容そのものは、必ず別に出す */
function Summary({ approval: { summary, reasons } }: { approval: ToolApproval }) {
  return (
    <div className="space-y-1.5 rounded-lg bg-amber-50 p-3 dark:bg-amber-950/40">
      {reasons && reasons.length > 0 && <p className="font-medium text-amber-800 dark:text-amber-300">{reasons.join("、")}です</p>}
      {!summary ? (
        <p className="flex items-center gap-1.5 text-xs text-zinc-500">
          <Loader2 className="size-3.5 animate-spin" /> AI が要約しています。待たずに決めても構いません
        </p>
      ) : "error" in summary ? (
        <p className="text-xs text-zinc-500 [overflow-wrap:anywhere]">要約できませんでした（{summary.error}）</p>
      ) : (
        <>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 [overflow-wrap:anywhere]">
            {(
              [
                ["やりたいこと", summary.purpose],
                ["起きること", summary.effect],
                ["気をつけること", summary.caution],
              ] as const
            ).map(
              ([k, v]) =>
                v && (
                  <Fragment key={k}>
                    <dt className="text-zinc-500">{k}</dt>
                    <dd>{v}</dd>
                  </Fragment>
                ),
            )}
          </dl>
          <p className="text-xs text-zinc-500">AI の要約です。間違うことがあるので、下の内容も確かめてください</p>
        </>
      )}
    </div>
  );
}

const AppFrame = lazy(() => import("./AppFrame"));

/** 近くまで来てから読み込む。長い会話で、全部の画面が一度に動き出さないように */
export function AppView({ id }: { id: string }) {
  const at = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const seen = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && setNear(true), { rootMargin: "300px" });
    seen.observe(at.current!);
    return () => seen.disconnect();
  }, []);
  return (
    <div ref={at} className="min-h-40">
      {near && (
        <Suspense fallback={null}>
          <AppFrame id={id} />
        </Suspense>
      )}
    </div>
  );
}

/** 道具の呼び出し 1 回分。実行中・成功・失敗・結果なしを示し、開くと引数と結果を読める */
export function ToolCard({ call, title }: { call: ToolCallView; title?: string }) {
  const { toolProviders, report } = useApp();
  const [toggled, setOpen] = useState<boolean>();
  const { pending, approval, question } = call;
  const asked = (call.asked ?? []).map(askedView);
  const waiting = !!pending || !!question;
  const open = toggled ?? waiting; // 返事を待つものは最初から開く
  const [full, setFull] = useState<string>();
  const [loading, setLoading] = useState(false);
  const { status } = call;
  const label = title ?? (call.name === "read_skill" ? "手順書を読む" : undefined) ?? toolProviders.flatMap((p) => p.tools).find((t) => t.callName === call.name)?.label ?? call.name;
  const text = textOf(call.content);
  const images = (call.content ?? []).filter((p) => p.type === "image");
  const args = pending ? pending.args : call.args; // 承認するのは、実際に実行する値
  const hasArgs = !!args && typeof args === "object" && Object.keys(args).length > 0;
  const command = commandOf(call.name, args);
  const workspace = useContext(WorkspaceContext);
  // 書き終わる前や、断ったものは開かない（まだないことがある）
  const file = !waiting && status !== "running" && workspaceFileOf(call.name, args, workspace?.workDir);
  const refused = status === "error" && !!approval && approval.status !== "approved" && approval.status !== "auto-approved";
  const summary = refused ? approval!.note : status === "error" ? text.trim().split("\n")[0] : status === "missing" ? "結果がありません" : (skillOf(call.name, args) ?? argsSummary(args));

  const loadFull = async () => {
    setLoading(true);
    try {
      setFull(await api.toolOutput(call.fullOutputId!));
    } catch (e) {
      report(e);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div data-waiting={pending?.id ?? question?.id} className={cx("mt-2 w-fit max-w-full rounded-xl border text-[13px] sm:max-w-[85%]", waiting ? "border-amber-400 dark:border-amber-600" : "border-zinc-200 dark:border-zinc-800")}>
      <div className="flex min-w-0 items-center">
      <button className="flex w-full min-w-0 items-center gap-2 px-3 py-2 text-left text-zinc-600 dark:text-zinc-400" onClick={() => setOpen(!open)} aria-expanded={open}>
        {waiting ? (
          <Hand className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-label={pending ? "承認待ち" : "答え待ち"} />
        ) : refused ? (
          <Ban className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-label="実行していません" />
        ) : status === "running" ? (
          <Loader2 className="size-3.5 shrink-0 animate-spin" aria-label="実行中" />
        ) : status === "done" ? (
          <Check className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-label="成功" />
        ) : status === "error" ? (
          <X className="size-3.5 shrink-0 text-red-600 dark:text-red-400" aria-label="失敗" />
        ) : (
          <CircleSlash className="size-3.5 shrink-0 text-zinc-400" aria-label="結果なし" />
        )}
        <span className="shrink-0 font-medium">{label}</span>
        {summary && <span className={cx("min-w-0 truncate", status === "error" && !refused ? "text-red-600 dark:text-red-400" : "text-zinc-500")}>{summary}</span>}
        {(waiting || approval || asked.length > 0) && <span className={cx("ml-auto shrink-0 pl-2 text-xs", waiting || refused ? "text-amber-700 dark:text-amber-400" : "text-zinc-400")}>{pending ? "承認待ち" : question ? "答え待ち" : approval ? MARKS[approval.status] : `確認：${asked.at(-1)!.result}`}</span>}
        <ChevronRight className={cx(!waiting && !approval && !asked.length && "ml-auto", "size-3.5 shrink-0 transition-transform", open && "rotate-90")} />
      </button>
      {file && workspace && (
        <button
          type="button"
          className="mr-1.5 shrink-0 rounded-md p-1.5 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
          onClick={() => workspace.open(file)}
          aria-label={`${file} を作業フォルダで開く`}
          title="作業フォルダで開く"
        >
          <FolderOpen className="size-3.5" />
        </button>
      )}
      </div>
      {open && (
        <div className="space-y-2 border-t border-zinc-200 p-3 dark:border-zinc-800">
          {pending?.source && <p className="text-xs text-zinc-500">「{pending.source.name}」からの依頼です。この会話の Bot が呼んだものではありません</p>}
          {pending && <Summary approval={pending} />}
          {command ? (
            <div>
              <p className="mb-1 text-xs text-zinc-500">コマンド（場所：{command.cwd ?? "作業フォルダ"}）</p>
              <pre className={pre}>{command.command}</pre>
              {Object.keys(command.rest).length > 0 && <pre className="mt-1 text-xs whitespace-pre-wrap text-zinc-500 [overflow-wrap:anywhere]">{showArgs(command.rest)}</pre>}
            </div>
          ) : (
            hasArgs && (
              <div>
                <p className="mb-1 text-xs text-zinc-500">引数</p>
                <pre className={pre}>{showArgs(args)}</pre>
              </div>
            )
          )}
          {!pending && approval?.note && <p className="text-xs text-zinc-500 [overflow-wrap:anywhere]">{approval.status.startsWith("auto-") ? "AI の判断" : "理由"}：{approval.note}</p>}
          {asked.map((q, i) => (
            <div key={i} className="space-y-1 rounded-lg bg-zinc-50 p-3 dark:bg-zinc-900">
              <p className="text-xs text-zinc-500">
                {q.title}・{q.result}（{q.when}）
              </p>
              {q.message && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{q.message}</p>}
              {q.answers.map((a, j) => (
                <p key={j} className="font-medium [overflow-wrap:anywhere]">
                  {a}
                </p>
              ))}
            </div>
          ))}
          {pending ? (
            <Decision key={pending.id} approval={pending} />
          ) : question ? (
            <QuestionCard key={question.id} question={question} />
          ) : (
          <div>
            <p className="mb-1 text-xs text-zinc-500">{status === "running" ? "途中経過" : full !== undefined ? "結果の全文" : "結果"}</p>
            {text || full ? (
              <pre className={pre}>{full ?? text}</pre>
            ) : (
              !images.length && <p className="text-zinc-500">{status === "running" ? "まだありません" : status === "missing" ? "結果がありません" : "（空）"}</p>
            )}
            {images.map((img, i) => (
              <img key={i} src={`data:${img.mimeType};base64,${img.data}`} alt="" className="mt-2 max-h-80 rounded-lg" />
            ))}
          </div>
          )}
          {call.fullOutputId && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500">
              {full === undefined ? (
                <Button size="sm" loading={loading} onClick={() => void loadFull()}>
                  全文を表示
                </Button>
              ) : (
                <Button size="sm" onClick={() => setFull(undefined)}>
                  モデルに渡した部分だけを表示
                </Button>
              )}
              長いため、モデルには一部だけを渡しました
            </div>
          )}
        </div>
      )}
    </div>
  );
}
