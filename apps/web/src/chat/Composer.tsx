import { useEffect, useRef, useState } from "react";
import { ArrowUp, MessageCircleQuestion, Plus, Square, X } from "lucide-react";
import type { UserInput } from "../lib/api";
import { cx } from "../components/ui";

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
}) {
  const [text, setText] = useState("");
  const [images, setImages] = useState<Img[]>([]);
  const ta = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);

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
    setImages((cur) => (cur.length ? cur : (restore.images ?? [])));
  }, [restore]);

  const open = !running || sendWhileRunning || !!question;
  const canSend = open && !disabled && text.trim().length > 0 && !(question && images.length);

  useEffect(() => {
    if (question) ta.current?.focus();
  }, [!!question]);
  const submit = () => {
    if (!canSend) return;
    onSend({ text: text.trim(), images: images.length ? images : undefined });
    setText("");
    setImages([]);
  };

  const addFiles = async (files: FileList | File[]) => {
    const imgs = await Promise.all([...files].filter((f) => f.type.startsWith("image/")).map(readImage));
    setImages((cur) => [...cur, ...imgs]);
  };

  return (
    <div className="rounded-[1.75rem] bg-zinc-100 shadow-sm dark:bg-[#303030]">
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
      {images.length > 0 && (
        <div className="flex flex-wrap gap-2 px-4 pt-3">
          {images.map((img, i) => (
            <div key={i} className="relative">
              <img src={`data:${img.mimeType};base64,${img.data}`} alt="" className="size-16 rounded-lg object-cover" />
              <button
                className="absolute -top-1.5 -right-1.5 rounded-full bg-zinc-900 p-0.5 text-white dark:bg-zinc-100 dark:text-zinc-900"
                onClick={() => setImages((cur) => cur.filter((_, j) => j !== i))}
                aria-label="画像を外す"
              >
                <X className="size-3" />
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="flex items-end gap-1 p-2">
        {allowImages && !question ? (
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
            <button className="shrink-0 rounded-full p-2.5 hover:bg-black/6 dark:hover:bg-white/10" onClick={() => file.current?.click()} title="画像を添付">
              <Plus className="size-5" />
            </button>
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
