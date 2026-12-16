import { useState } from "react";
import { Check, ChevronRight, CircleSlash, Loader2, X } from "lucide-react";
import { api, type ChatMessage } from "../lib/api";
import { useApp } from "../lib/store";
import { Button, cx } from "../components/ui";
import { argsSummary, type ToolCallView } from "./toolCalls";

const textOf = (parts: ChatMessage["parts"] = []) => parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n");
const pre = "max-h-80 overflow-auto rounded-lg bg-zinc-50 p-3 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere] dark:bg-zinc-900";

/** 道具の呼び出し 1 回分。実行中・成功・失敗・結果なしを示し、開くと引数と結果を読める */
export function ToolCard({ call, title }: { call: ToolCallView; title?: string }) {
  const { toolProviders, report } = useApp();
  const [open, setOpen] = useState(false);
  const [full, setFull] = useState<string>();
  const [loading, setLoading] = useState(false);
  const { status } = call;
  const label = title ?? toolProviders.flatMap((p) => p.tools).find((t) => t.callName === call.name)?.label ?? call.name;
  const text = textOf(call.content);
  const images = (call.content ?? []).filter((p) => p.type === "image");
  const hasArgs = !!call.args && typeof call.args === "object" && Object.keys(call.args).length > 0;
  const summary = status === "error" ? text.trim().split("\n")[0] : status === "missing" ? "結果がありません" : argsSummary(call.args);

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
    <div className="mt-2 w-fit max-w-full rounded-xl border border-zinc-200 text-[13px] sm:max-w-[85%] dark:border-zinc-800">
      <button className="flex w-full min-w-0 items-center gap-2 px-3 py-2 text-left text-zinc-600 dark:text-zinc-400" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        {status === "running" ? (
          <Loader2 className="size-3.5 shrink-0 animate-spin" aria-label="実行中" />
        ) : status === "done" ? (
          <Check className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-label="成功" />
        ) : status === "error" ? (
          <X className="size-3.5 shrink-0 text-red-600 dark:text-red-400" aria-label="失敗" />
        ) : (
          <CircleSlash className="size-3.5 shrink-0 text-zinc-400" aria-label="結果なし" />
        )}
        <span className="shrink-0 font-medium">{label}</span>
        {summary && <span className={cx("min-w-0 truncate", status === "error" ? "text-red-600 dark:text-red-400" : "text-zinc-500")}>{summary}</span>}
        <ChevronRight className={cx("ml-auto size-3.5 shrink-0 transition-transform", open && "rotate-90")} />
      </button>
      {open && (
        <div className="space-y-2 border-t border-zinc-200 p-3 dark:border-zinc-800">
          {hasArgs && (
            <div>
              <p className="mb-1 text-xs text-zinc-500">引数</p>
              <pre className={pre}>{JSON.stringify(call.args, null, 2)}</pre>
            </div>
          )}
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
