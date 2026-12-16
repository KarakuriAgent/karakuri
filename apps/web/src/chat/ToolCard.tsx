import { useState } from "react";
import { Ban, Check, ChevronRight, CircleSlash, Hand, Loader2, X } from "lucide-react";
import { api, ApiError, type ChatMessage, type ToolApproval } from "../lib/api";
import { useApp } from "../lib/store";
import { Button, cx, Input } from "../components/ui";
import { argsSummary, showArgs, type ToolCallView } from "./toolCalls";

const textOf = (parts: ChatMessage["parts"] = []) => parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n");
const pre = "max-h-80 overflow-auto rounded-lg bg-zinc-50 p-3 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere] dark:bg-zinc-900";

const MARKS: Record<NonNullable<ToolCallView["approval"]>["status"], string> = {
  approved: "許可済み",
  denied: "拒否",
  expired: "期限切れ",
  cancelled: "取り消し",
  blocked: "禁止",
  "auto-approved": "自動で許可",
  "auto-denied": "自動で拒否",
};

/** 許可か拒否を選ぶ。キーだけで許可されないよう、最初にフォーカスしない */
function Decision({ approval }: { approval: ToolApproval }) {
  const { report, toast, reloadApprovals } = useApp();
  const [busy, setBusy] = useState<"approve" | "deny" | null>(null);
  const [note, setNote] = useState<string>();

  const decide = async (decision: "approve" | "deny") => {
    setBusy(decision);
    try {
      await api.decideApproval(approval.id, decision, decision === "deny" ? note?.trim() : undefined);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) toast(e.message);
      else report(e);
      setBusy(null);
    }
    await reloadApprovals().catch(report);
  };

  return (
    <div className="space-y-2">
      {note !== undefined && <Input value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} placeholder="拒否の理由（Bot に伝えます）" aria-label="拒否の理由" />}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" loading={busy === "deny"} disabled={!!busy} onClick={() => void decide("deny")}>
          拒否
        </Button>
        <Button size="sm" variant="primary" loading={busy === "approve"} disabled={!!busy} onClick={() => void decide("approve")}>
          許可して実行
        </Button>
        {note === undefined && (
          <button className="text-xs text-zinc-500 hover:underline" onClick={() => setNote("")}>
            理由を添えて拒否
          </button>
        )}
      </div>
    </div>
  );
}

/** 道具の呼び出し 1 回分。実行中・成功・失敗・結果なしを示し、開くと引数と結果を読める */
export function ToolCard({ call, title }: { call: ToolCallView; title?: string }) {
  const { toolProviders, report } = useApp();
  const [toggled, setOpen] = useState<boolean>();
  const { pending, approval } = call;
  const open = toggled ?? !!pending; // 承認待ちは最初から開く
  const [full, setFull] = useState<string>();
  const [loading, setLoading] = useState(false);
  const { status } = call;
  const label = title ?? toolProviders.flatMap((p) => p.tools).find((t) => t.callName === call.name)?.label ?? call.name;
  const text = textOf(call.content);
  const images = (call.content ?? []).filter((p) => p.type === "image");
  const args = pending ? pending.args : call.args; // 承認するのは、実際に実行する値
  const hasArgs = !!args && typeof args === "object" && Object.keys(args).length > 0;
  const refused = status === "error" && !!approval && approval.status !== "approved" && approval.status !== "auto-approved";
  const summary = refused ? approval!.note : status === "error" ? text.trim().split("\n")[0] : status === "missing" ? "結果がありません" : argsSummary(args);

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
    <div data-approval={pending?.id} className={cx("mt-2 w-fit max-w-full rounded-xl border text-[13px] sm:max-w-[85%]", pending ? "border-amber-400 dark:border-amber-600" : "border-zinc-200 dark:border-zinc-800")}>
      <button className="flex w-full min-w-0 items-center gap-2 px-3 py-2 text-left text-zinc-600 dark:text-zinc-400" onClick={() => setOpen(!open)} aria-expanded={open}>
        {pending ? (
          <Hand className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-label="承認待ち" />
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
        {(pending || approval) && <span className={cx("ml-auto shrink-0 pl-2 text-xs", pending || refused ? "text-amber-700 dark:text-amber-400" : "text-zinc-400")}>{pending ? "承認待ち" : MARKS[approval!.status]}</span>}
        <ChevronRight className={cx(!pending && !approval && "ml-auto", "size-3.5 shrink-0 transition-transform", open && "rotate-90")} />
      </button>
      {open && (
        <div className="space-y-2 border-t border-zinc-200 p-3 dark:border-zinc-800">
          {hasArgs && (
            <div>
              <p className="mb-1 text-xs text-zinc-500">引数</p>
              <pre className={pre}>{showArgs(args)}</pre>
            </div>
          )}
          {!pending && approval?.note && <p className="text-xs text-zinc-500 [overflow-wrap:anywhere]">{approval.status.startsWith("auto-") ? "AI の判断" : "理由"}：{approval.note}</p>}
          {pending ? (
            <Decision key={pending.id} approval={pending} />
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
