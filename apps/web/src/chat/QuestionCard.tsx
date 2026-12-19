import { useState } from "react";
import { ExternalLink } from "lucide-react";
import { api, ApiError, type QuestionField, type ToolQuestion } from "../lib/api";
import { useApp } from "../lib/store";
import { Button, Checkbox, cx, Input, Select } from "../components/ui";
import { reveal } from "@karakuri/client";

type Value = string | string[];

const two = (n: number) => String(n).padStart(2, "0");
/** 日時の入力欄は、時差のない手元の時刻で扱う */
const toLocal = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
};

function initial(f: QuestionField): Value {
  if (f.type === "multi") return f.default ?? [];
  if (f.default === undefined) return "";
  return f.type === "text" && f.format === "date-time" ? toLocal(f.default) : String(f.default);
}

/** 空のものは送らない */
function toAnswer(f: QuestionField, v: Value): unknown {
  if (Array.isArray(v)) return v.length || f.required ? v : undefined;
  if (v === "") return undefined;
  if (f.type === "number") return Number(v);
  if (f.type === "boolean") return v === "true";
  return f.type === "text" && f.format === "date-time" ? new Date(v).toISOString() : v;
}

const INPUT_TYPES = { email: "email", uri: "url", date: "date", "date-time": "datetime-local" } as const;

function FieldInput({ field: f, value, onChange }: { field: QuestionField; value: Value; onChange(v: Value): void }) {
  const title = (
    <span className="text-[13px] font-medium">
      {f.label}
      {f.required && <span className="ml-1 text-xs font-normal text-zinc-500">必須</span>}
    </span>
  );
  const hint = f.description && <span className="block text-xs text-zinc-500 [overflow-wrap:anywhere]">{f.description}</span>;
  if (f.type === "multi") {
    const cur = value as string[];
    return (
      <fieldset className="space-y-1.5">
        <legend>{title}</legend>
        {hint}
        <div className="flex flex-col items-start gap-1.5">
          {f.options.map((o) => (
            <Checkbox key={o.value} label={o.label} checked={cur.includes(o.value)} onChange={(on) => onChange(on ? [...cur, o.value] : cur.filter((x) => x !== o.value))} />
          ))}
        </div>
      </fieldset>
    );
  }
  const common = { value: value as string, required: f.required, onChange: (e: { target: { value: string } }) => onChange(e.target.value) };
  const options = f.type === "select" ? f.options : f.type === "boolean" ? [{ value: "true", label: "はい" }, { value: "false", label: "いいえ" }] : undefined;
  return (
    <label className="block space-y-1.5">
      {title}
      {hint}
      {options ? (
        <Select {...common}>
          <option value="">選んでください</option>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      ) : f.type === "number" ? (
        <Input {...common} type="number" step={f.integer ? 1 : "any"} min={f.min} max={f.max} />
      ) : (
        f.type === "text" && <Input {...common} type={f.format ? INPUT_TYPES[f.format] : "text"} minLength={f.minLength} maxLength={f.maxLength} autoComplete="off" />
      )}
    </label>
  );
}

/** 道具の途中で届いた質問。答えは、聞いたサーバーにだけ渡る */
export function QuestionCard({ question: q }: { question: ToolQuestion }) {
  const { report, toast, reloadQuestions } = useApp();
  const r = q.request;
  const fields = r.type === "form" ? r.fields : [];
  const [values, setValues] = useState<Value[]>(() => fields.map(initial));
  const [opened, setOpened] = useState(false);
  const [busy, setBusy] = useState<"accept" | "decline" | null>(null);

  const answer = async (action: "accept" | "decline") => {
    setBusy(action);
    try {
      const entries = fields.map((f, i) => [f.name, toAnswer(f, values[i]!)] as const).filter(([, v]) => v !== undefined);
      await api.answerQuestion(q.id, action, action === "accept" && r.type === "form" ? Object.fromEntries(entries) : undefined);
    } catch (e) {
      setBusy(null);
      // 形が合わないときは、直して送り直せる
      if (!(e instanceof ApiError && e.status === 409)) return report(e);
      toast(e.message);
    }
    await reloadQuestions().catch(report);
  };

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        void answer("accept");
      }}
    >
      <div className="space-y-1.5 rounded-lg bg-amber-50 p-3 dark:bg-amber-950/40">
        <p className="font-medium text-amber-800 dark:text-amber-300">{r.type === "model" ? `「${q.from}」が、この Bot の AI モデルを使おうとしています` : `「${q.from}」からの質問です`}</p>
        {r.type !== "model" && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{reveal(r.message)}</p>}
        <p className="text-xs text-zinc-500">
          {r.type === "model"
            ? "下の文章がモデルに送られ、答えがこのサーバーに渡ります。会話の内容は渡りません"
            : r.type === "url"
              ? "外のページで操作します。行き先を確かめてから開き、終わったらここに戻ってください"
              : "答えはこのサーバーに渡し、karakuri には保存しません（サーバーが結果に含めた分は、会話に残ります）。パスワードや鍵は入力しないでください"}
        </p>
      </div>
      {fields.map((f, i) => (
        <FieldInput key={f.name} field={f} value={values[i]!} onChange={(v) => setValues((cur) => cur.map((x, j) => (j === i ? v : x)))} />
      ))}
      {r.type === "url" && (
        <div className="space-y-1">
          <p className="text-xs text-zinc-500">開くページ</p>
          <p className="text-base font-semibold [overflow-wrap:anywhere]">{new URL(r.url).host}</p>
          <p className="font-mono text-xs text-zinc-500 [overflow-wrap:anywhere]">{reveal(r.url)}</p>
        </div>
      )}
      {r.type === "model" && (
        <div className="space-y-2">
          {[r.system && (["指示", r.system] as const), ["文章", r.text] as const].map(
            (x) =>
              x && (
                <div key={x[0]}>
                  <p className="mb-1 text-xs text-zinc-500">{x[0]}</p>
                  <pre className="max-h-80 overflow-auto rounded-lg bg-zinc-50 p-3 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere] dark:bg-zinc-900">{reveal(x[1])}</pre>
                </div>
              ),
          )}
          {r.images?.map((img, i) => <img key={i} src={`data:${img.mimeType};base64,${img.data}`} alt="" className="max-h-80 rounded-lg" />)}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" loading={busy === "decline"} disabled={!!busy} onClick={() => void answer("decline")}>
          {r.type === "model" ? "使わせない" : "答えない"}
        </Button>
        {r.type === "url" && (
          <a
            href={r.url}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => setOpened(true)}
            className={cx("inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[13px] font-medium", opened ? "border-zinc-300 dark:border-zinc-700" : "border-transparent bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900")}
          >
            <ExternalLink className="size-3.5" /> ページを開く
          </a>
        )}
        <Button type="submit" size="sm" variant={r.type === "url" && !opened ? "secondary" : "primary"} loading={busy === "accept"} disabled={!!busy || (r.type === "url" && !opened)}>
          {r.type === "form" ? "送る" : r.type === "url" ? "終わったので続ける" : "使わせる"}
        </Button>
      </div>
    </form>
  );
}
