import { useEffect, useState } from "react";
import { File, FileText, ImageOff, X } from "lucide-react";
import { Spinner } from "@/components/ui/spinner";
import { isPicture, readStoredFile, type StoredFile } from "@/lib/storedFiles";
import { cn } from "@/lib/utils";

function formatSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 999_500) return `${Math.round(bytes / 1000)} KB`;
  if (bytes < 999_500_000) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${(bytes / 1e9).toFixed(1)} GB`;
}

const PLATE = "h-10 shrink-0 rounded-[10px]";

function Picture({ file }: { file: StoredFile }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const { id, type } = file;
  useEffect(() => {
    let gone = false;
    let address: string | null = null;
    readStoredFile({ id, type }).then(
      (blob) => {
        if (gone) return;
        address = URL.createObjectURL(blob);
        setUrl(address);
      },
      () => setFailed(true),
    );
    return () => {
      gone = true;
      if (address) URL.revokeObjectURL(address);
    };
  }, [id, type]);
  if (failed) {
    return (
      <span className={cn(PLATE, "grid w-10 place-items-center bg-track text-ink-2")}>
        <ImageOff className="size-4" />
      </span>
    );
  }
  return (
    <span className={cn(PLATE, "w-14 overflow-hidden bg-track")}>
      {url && <img src={url} alt="" onError={() => setFailed(true)} className="size-full object-cover" />}
    </span>
  );
}

/** What goes along with the line. Pictures show themselves. */
export function FileCards({
  files,
  adding,
  onRemove,
  className,
}: {
  files: StoredFile[];
  /** How many are being copied */
  adding: number;
  onRemove: (file: StoredFile) => void;
  className?: string;
}) {
  return (
    <ul aria-label="Files" className={cn("flex max-h-32 flex-wrap gap-2 overflow-y-auto", className)}>
      {files.map((file) => {
        const dot = file.name.lastIndexOf(".");
        const ending = dot > 0 ? file.name.slice(dot + 1).toUpperCase() : "";
        const picture = isPicture(file);
        const isPdf = ending === "PDF";
        return (
          <li key={file.id} className="flex max-w-60 items-center gap-2.5 rounded-2xl bg-well p-1.5 pr-2">
            {picture ? (
              <Picture file={file} />
            ) : (
              <span
                className={cn(
                  PLATE,
                  "flex w-10 flex-col items-center justify-center",
                  isPdf ? "bg-danger-soft text-danger-ink" : "bg-blue-soft text-blue-ink",
                )}
              >
                {isPdf ? <FileText className="size-[18px]" /> : <File className="size-[18px]" />}
              </span>
            )}
            <span className="min-w-0">
              <span title={file.name} className="block truncate text-xs leading-4 font-medium">
                {picture && dot > 0 ? file.name.slice(0, dot) : file.name}
              </span>
              <span className="block truncate text-[11px] leading-4 text-ink-2">
                {[ending, formatSize(file.size)].filter(Boolean).join(", ")}
              </span>
            </span>
            <button
              type="button"
              aria-label={`Remove ${file.name}`}
              onClick={() => onRemove(file)}
              className="grid size-6 shrink-0 place-items-center rounded-full bg-track text-ink-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="size-3" />
            </button>
          </li>
        );
      })}
      {adding > 0 && (
        <li role="status" className="flex h-[52px] items-center gap-2 rounded-2xl bg-well px-3.5 text-xs text-ink-2">
          <Spinner className="size-3.5 text-primary" />
          {adding === 1 ? "Adding a file" : `Adding ${adding} files`}
        </li>
      )}
    </ul>
  );
}
