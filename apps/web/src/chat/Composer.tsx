import { useEffect, useRef, useState } from "react";
import { ArrowUp, ImagePlus, Square, X } from "lucide-react";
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

  const canSend = (!running || sendWhileRunning) && !disabled && text.trim().length > 0;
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
    <div className="rounded-3xl border border-zinc-200 bg-white shadow-sm focus-within:border-zinc-400 dark:border-zinc-800 dark:bg-zinc-900 dark:focus-within:border-zinc-600">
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
      <textarea
        ref={ta}
        rows={1}
        value={text}
        disabled={disabled}
        placeholder={placeholder ?? "メッセージを入力"}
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
        className="block max-h-60 w-full resize-none bg-transparent px-5 pt-3.5 pb-1 text-[15px] leading-7 outline-none placeholder:text-zinc-400"
      />
      <div className="flex items-center justify-between px-3 pb-2.5">
        <div>
          {allowImages && (
            <>
              <input ref={file} type="file" accept="image/*" multiple hidden onChange={(e) => {
                  if (e.target.files) void addFiles([...e.target.files]);
                  e.target.value = ""; // 同じ画像をもう一度選べるように
                }} />
              <button
                className="rounded-full p-2 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                onClick={() => file.current?.click()}
                title="画像を添付"
              >
                <ImagePlus className="size-5" />
              </button>
            </>
          )}
        </div>
        <div className="flex items-center gap-1.5">
        {running && (
          <button className="rounded-full bg-zinc-900 p-2 text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900" onClick={onStop} title="停止">
            <Square className="size-4 fill-current" />
          </button>
        )}
        {(!running || sendWhileRunning) && (
          <button
            className={cx(
              "rounded-full p-2 transition-colors",
              canSend ? "bg-zinc-900 text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900" : "bg-zinc-200 text-zinc-400 dark:bg-zinc-800 dark:text-zinc-600",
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
    </div>
  );
}
