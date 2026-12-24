import { Download, FileIcon } from "lucide-react";
import { fileSize, type ToolCallView } from "@karakuri/client";

const IMAGES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const url = (id: string) => `/v1/tool-files/${encodeURIComponent(id)}`;

/** 道具が作ったファイルと、カードに付いたファイル。画像はその場で見せ、押すと元の大きさで開く */
export function ToolFiles({ files }: { files: (NonNullable<ToolCallView["files"]>[number] & { size?: number })[] }) {
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {files.map((f) =>
        IMAGES.has(f.mimeType) ? (
          <figure key={f.id} className="group/file relative w-fit max-w-full sm:max-w-[85%]">
            <a href={url(f.id)} target="_blank" rel="noreferrer">
              <img src={url(f.id)} alt={f.name} loading="lazy" className="max-h-96 rounded-xl border border-zinc-200 dark:border-zinc-800" />
            </a>
            <a
              href={`${url(f.id)}?download`}
              download={f.name}
              aria-label={`${f.name} を保存`}
              title="保存"
              className="absolute top-2 right-2 rounded-lg bg-black/50 p-1.5 text-white transition-opacity pointer-fine:opacity-0 group-hover/file:opacity-100 focus:opacity-100"
            >
              <Download className="size-4" />
            </a>
          </figure>
        ) : (
          <a key={f.id} href={`${url(f.id)}?download`} download={f.name} className="flex items-center gap-1.5 rounded-xl border border-zinc-200 px-3 py-2 text-[13px] dark:border-zinc-800">
            <FileIcon className="size-3.5" /> {f.name}
            {f.size !== undefined && <span className="text-xs text-zinc-500">{fileSize(f.size)}</span>}
          </a>
        ),
      )}
    </div>
  );
}
