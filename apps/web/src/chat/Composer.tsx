import { useEffect, useRef, useState } from "react";
import { base64Source, blobSource } from "@karakuri/client";
import { useAttachments } from "@karakuri/client/react";
import { AlertTriangle, ArrowUp, FileText, ImagePlus, MessageCircleQuestion, Plus, Square, X } from "lucide-react";
import type { ToolPromptResult, ToolProviderView, UserInput } from "../lib/api";
import { useApp } from "../lib/store";
import { cx } from "../components/ui";
import { PromptPicker } from "./PromptPicker";

const item = "flex w-full items-center gap-2.5 px-4 py-2 text-left hover:bg-zinc-100 dark:hover:bg-zinc-800";

type Img = { mimeType: string; data: string };

const readImage = (file: File) =>
  new Promise<Img>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const url = String(r.result);
      resolve({ mimeType: file.type, data: url.slice(url.indexOf(",") + 1) });
    };
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });

export function Composer({
  onSend,
  onStop,
  running,
  sendWhileRunning,
  disabled,
  allowImages,
  placeholder,
  autoFocus,
  restore,
  question,
  promptProviders = [],
  insertion,
  attached = [],
  onDraft,
}: {
  onSend(input: UserInput): void;
  onStop(): void;
  running: boolean;
  /** 実行中でも送れるか */
  sendWhileRunning?: boolean;
  disabled?: boolean;
  allowImages: boolean;
  placeholder?: string;
  autoFocus?: boolean;
  /** 送れなかった入力。変わったら入力欄に戻す */
  restore?: UserInput | null;
  /** 承認のカードについての質問を書いているとき。実行中でも送れる */
  question?: { text: string; onCancel(): void };
  /** 定型文を選べる提供元 */
  promptProviders?: ToolProviderView[];
  /** 変わったら、今の入力の後ろに足す */
  insertion?: { text: string };
  /** 発言に添えるもの */
  attached?: { id: string; name: string; text: string; remove(): void }[];
  /** 入力が止まったときの下書き。送信より前に過去の記録を探しておくため */
  onDraft?(text: string): void;
}) {
  const [text, setText] = useState("");
  const attachments = useAttachments();
  const images = attachments.items;
  const [menu, setMenu] = useState(false);
  const [picking, setPicking] = useState(false);
  const { toast } = useApp();
  const ta = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  /** 日本語入力の変換中。変換中の文字は下書きとして送らない */
  const [composing, setComposing] = useState(false);
  const drafted = useRef("");
  // 親が描き直すたびに関数が変わっても、待ち時間を数え直さない
  const draftRef = useRef(onDraft);
  draftRef.current = onDraft;

  useEffect(() => {
    const t = text.trim();
    if (!draftRef.current || composing || question || t.length < 2 || t === drafted.current) return;
    const timer = setTimeout(() => {
      drafted.current = t;
      draftRef.current?.(t);
    }, 300);
    return () => clearTimeout(timer);
  }, [text, composing, !!question]);

  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [text]);

  useEffect(() => {
    if (autoFocus) ta.current?.focus();
  }, [autoFocus]);

  useEffect(() => {
    if (!restore) return;
    setText((cur) => cur || restore.text);
    attachments.restore(restore.attachments);
  }, [restore]);

  useEffect(() => {
    if (insertion) setText((cur) => [cur.trimEnd(), insertion.text].filter(Boolean).join("\n\n"));
  }, [insertion]);

  const open = !running || sendWhileRunning || !!question;
  const imageBlocked = !question && !allowImages && images.length > 0;
  const canSend = open && !disabled && text.trim().length > 0 && !(question && images.length) && !imageBlocked && !attachments.uploading;

  useEffect(() => {
    if (question) ta.current?.focus();
  }, [!!question]);
  const submit = () => {
    if (!canSend) return;
    onSend({ text: text.trim(), ...(attachments.ready.length ? { attachments: attachments.ready } : {}) });
    // 同じ文をまた書いたときも、下書きを送る
    drafted.current = "";
    setText("");
    attachments.clear();
  };

  /** 入れるだけ。送るのはユーザー */
  const insert = (r: ToolPromptResult) => {
    setPicking(false);
    setText((cur) => [cur.trimEnd(), r.text].filter(Boolean).join("\n\n"));
    if (r.images.length) {
      if (allowImages) for (const img of r.images) attachments.add(base64Source(img.data, "image", img.mimeType), img);
      else toast("このモデルは画像を読めないため、定型文の画像は入れませんでした");
    }
    ta.current?.focus();
  };

  const addFiles = async (files: FileList | File[]) => {
    for (const f of [...files].filter((f) => f.type.startsWith("image/"))) attachments.add(blobSource(f), await readImage(f));
  };

  return (
    <div className="rounded-[1.75rem] bg-zinc-100 shadow-sm dark:bg-[#303030]">
      {!question && attached.length > 0 && (
        <ul className="flex flex-wrap gap-1.5 px-4 pt-3">
          {attached.map((a) => (
            <li key={a.id} title={a.text} className="inline-flex max-w-full items-center gap-1 rounded-full bg-zinc-200 px-2.5 py-1 text-xs dark:bg-zinc-700">
              <span className="truncate">画面「{a.name}」の内容を添える</span>
              <button onClick={a.remove} aria-label={`「${a.name}」の内容を添えない`}>
                <X className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {picking && <PromptPicker providers={promptProviders} onPick={insert} onClose={() => setPicking(false)} />}
      {question && (
        <div className="flex items-center gap-2 px-4 pt-3 text-xs text-amber-800 dark:text-amber-300">
          <MessageCircleQuestion className="size-4 shrink-0" />
          <span className="flex-1">
            {question.text}
            {images.length > 0 && "。画像は付けられないので、外してください"}
          </span>
          <button onClick={question.onCancel} aria-label="質問をやめる">
            <X className="size-4" />
          </button>
        </div>
      )}
      {imageBlocked && (
        <div className="flex items-center gap-2 px-4 pt-3 text-xs text-amber-800 dark:text-amber-300">
          <AlertTriangle className="size-4 shrink-0" />
          <span className="flex-1">このモデルは画像を読めないため、画像を外すか対応モデルを選んでください</span>
        </div>
      )}
      {images.length > 0 && (
        <div className="flex flex-wrap gap-2 px-4 pt-3">
          {images.map((img) => (
            <div key={img.key} className="relative">
              <img src={`data:${img.mimeType};base64,${img.data}`} alt="" className={cx("size-16 rounded-lg object-cover", !img.id && "opacity-50")} />
              {/* 送っている途中は、下に進み具合を出す */}
              {!img.id && (
                <div className="absolute inset-x-1.5 bottom-1.5 h-1 overflow-hidden rounded-full bg-black/20" role="progressbar" aria-label="画像を送っています" aria-valuenow={Math.round(img.progress * 100)}>
                  <div className="h-full bg-white transition-[width]" style={{ width: `${Math.max(8, img.progress * 100)}%` }} />
                </div>
              )}
              <button
                className="absolute -top-1.5 -right-1.5 rounded-full bg-zinc-900 p-0.5 text-white dark:bg-zinc-100 dark:text-zinc-900"
                onClick={() => attachments.remove(img.key)}
                aria-label="画像を外す"
              >
                <X className="size-3" />
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="flex items-end gap-1 p-2">
        {(allowImages || promptProviders.length > 0) && !question ? (
          <>
            <input
              ref={file}
              type="file"
              accept="image/*"
              multiple
              hidden
              onChange={(e) => {
                if (e.target.files) void addFiles([...e.target.files]);
                e.target.value = ""; // 同じ画像をもう一度選べるように
              }}
            />
            <div className="relative shrink-0">
              <button
                className="rounded-full p-2.5 hover:bg-black/6 dark:hover:bg-white/10"
                onClick={() => (promptProviders.length ? setMenu((m) => !m) : file.current?.click())}
                title={promptProviders.length ? "追加" : "画像を添付"}
                {...(promptProviders.length ? { "aria-expanded": menu } : {})}
              >
                <Plus className="size-5" />
              </button>
              {menu && (
                <>
                  <div className="fixed inset-0 z-10" onClick={() => setMenu(false)} />
                  <div className="absolute bottom-12 left-0 z-20 w-48 overflow-hidden rounded-2xl border border-zinc-200 bg-white py-1.5 text-sm shadow-xl dark:border-zinc-700 dark:bg-zinc-900">
                    {allowImages && (
                      <button className={item} onClick={() => (setMenu(false), file.current?.click())}>
                        <ImagePlus className="size-4" /> 画像を添付
                      </button>
                    )}
                    <button className={item} onClick={() => (setMenu(false), setPicking(true))}>
                      <FileText className="size-4" /> 定型文
                    </button>
                  </div>
                </>
              )}
            </div>
          </>
        ) : (
          <div className="w-2" />
        )}
        <textarea
          ref={ta}
          rows={1}
          value={text}
          disabled={disabled}
          placeholder={question ? "例：実行すると何が変わる？" : (placeholder ?? "メッセージを入力")}
          onChange={(e) => setText(e.target.value)}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onKeyDown={(e) => {
            // 日本語入力の変換確定の Enter では送信しない
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              e.preventDefault();
              submit();
            }
          }}
          onPaste={(e) => {
            if (!allowImages) return;
            const files = [...e.clipboardData.files];
            if (files.some((f) => f.type.startsWith("image/"))) {
              e.preventDefault();
              void addFiles(files);
            }
          }}
  className="block max-h-60 min-w-0 flex-1 resize-none bg-transparent px-1.5 py-1.5 text-[16px] leading-7 outline-none placeholder:text-zinc-500 sm:text-[15px]"
        />
        {running && (
          <button className="m-0.5 shrink-0 rounded-full bg-zinc-900 p-2.5 text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900" onClick={onStop} title="停止">
            <Square className="size-4 fill-current" />
          </button>
        )}
        {open && (
          <button
            className={cx(
              "m-0.5 shrink-0 rounded-full p-2.5 transition-colors",
              canSend ? "bg-zinc-900 text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900" : "text-zinc-400 dark:text-zinc-500",
            )}
            onClick={submit}
            disabled={!canSend}
            title="送信（Enter）"
          >
            <ArrowUp className="size-4" />
          </button>
        )}
      </div>
    </div>
  );
}
