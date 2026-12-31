import { useEffect, useRef, useState } from "react";
import { ExternalLink, File, FileText, FolderOpen, ImageOff, Link2, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Spinner } from "@/components/ui/spinner";
import { Tip } from "@/components/ui/tooltip";
import type { ShelfItem } from "@/db/queries/shelf";
import { errorText, toastError } from "@/lib/errors";
import { openInOS } from "@/lib/osOpen";
import { isPicture, readStoredFile, revealStoredFile, storedFilePath, type StoredFile } from "@/lib/storedFiles";
import { cn } from "@/lib/utils";
import { describeFiles, fileKind, hostOf, SHOW_IN_FOLDER } from "./shelfText";

/** An address for an `img`, once `wanted`. It is given back when the picture leaves the screen. */
function usePicture({ id, type }: StoredFile, wanted: boolean) {
  const [state, setState] = useState<{ url?: string; error?: unknown }>({});
  useEffect(() => {
    if (!wanted) return;
    let url: string | undefined;
    let current = true;
    readStoredFile({ id, type }).then(
      (blob) => {
        if (!current) return;
        url = URL.createObjectURL(blob);
        setState({ url });
      },
      (error) => current && setState({ error }),
    );
    return () => {
      current = false;
      if (url) URL.revokeObjectURL(url);
      setState({});
    };
  }, [id, type, wanted]);
  return state;
}

/**
 * Where the files are on this computer: null for one that is not here, and no entry
 * until that is known.
 */
export function useFilePlaces(files: StoredFile[]) {
  const [places, setPlaces] = useState<Record<string, string | null>>({});
  const key = files.map((f) => f.id).join();
  useEffect(() => {
    if (!key) return;
    let current = true;
    const ids = key.split(",");
    Promise.all(ids.map(storedFilePath)).then(
      (paths) => current && setPlaces(Object.fromEntries(ids.map((id, i) => [id, paths[i]]))),
      (err) => current && toastError("Couldn't find the files", err),
    );
    return () => {
      current = false;
    };
  }, [key]);
  return places;
}

const openFile = (path: string, name: string) =>
  void openInOS(path).catch((err) => toastError(`Couldn't open ${name}`, err));

const PLATE = "grid size-10 shrink-0 place-items-center overflow-hidden rounded-xl [&_svg]:size-[18px]";

/** A small picture of what the item is, in the list */
export function ItemLead({ item }: { item: ShelfItem }) {
  const [first] = item.files;
  if (first && isPicture(first)) return <Thumbnail key={first.id} file={first} />;
  if (item.url) return <LinkPlate />;
  if (first) return <FilePlate file={first} />;
  return (
    <span aria-hidden className={cn(PLATE, "bg-almond-soft font-display text-[17px] text-almond-ink")}>
      Aa
    </span>
  );
}

function LinkPlate() {
  return (
    <span aria-hidden className={cn(PLATE, "bg-blue-soft text-blue-ink group-aria-[current=true]/row:bg-card")}>
      <Link2 />
    </span>
  );
}

function FilePlate({ file }: { file: StoredFile }) {
  const kind = fileKind(file);
  return (
    <span
      aria-hidden
      className={cn(
        PLATE,
        "content-center gap-px [&_svg]:size-4",
        kind === "PDF" ? "bg-danger-soft text-danger-ink" : "bg-track text-ink-2",
      )}
    >
      {kind === "File" ? <File /> : <FileText />}
      {kind !== "File" && kind.length <= 4 && <span className="text-[11px] leading-3 font-bold">{kind}</span>}
    </span>
  );
}

function Thumbnail({ file }: { file: StoredFile }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [seen, setSeen] = useState(false);
  // Reading every picture of a long list at once would take a lot of memory
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => entry.isIntersecting && setSeen(true), { rootMargin: "200px" });
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  const { url, error } = usePicture(file, seen);
  return (
    <span ref={ref} aria-hidden className={cn(PLATE, "bg-track text-ink-2 ring-1 ring-border")}>
      {error !== undefined ? (
        <ImageOff />
      ) : (
        url && <img src={url} alt="" decoding="async" draggable={false} className="size-full object-cover object-left-top" />
      )}
    </span>
  );
}

const CARD = "flex min-h-16 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl p-3";

export function LinkCard({ url, title }: { url: string; title: string }) {
  return (
    <section aria-label="Link" className={cn(CARD, "bg-well")}>
      <LinkPlate />
      <div className="min-w-40 flex-1">
        <p className="truncate text-[13px] font-semibold">{title === url ? hostOf(url) : title}</p>
        <Tip label={url}>
          <p className="truncate text-xs text-blue-ink select-text">{url}</p>
        </Tip>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Button
          size="sm"
          variant="secondary"
          onClick={() => void openInOS(url).catch((err) => toastError("Couldn't open the link", err))}
        >
          <ExternalLink />
          Open
        </Button>
        <CopyButton text={url} label="Copy link">
          Copy
        </CopyButton>
      </div>
    </section>
  );
}

export function FileCard({ file, path }: { file: StoredFile; path: string }) {
  return (
    <section aria-label={file.name} className={cn(CARD, "bg-well")}>
      <FilePlate file={file} />
      <div className="min-w-40 flex-1">
        <p className="truncate text-[13px] font-semibold">{file.name}</p>
        <p className="truncate text-xs text-muted-foreground">{describeFiles([file])}</p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Button size="sm" variant="secondary" onClick={() => openFile(path, file.name)}>
          <ExternalLink />
          Open
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void revealStoredFile(file.id).catch((err) => toastError(`Couldn't show ${file.name}`, err))}
        >
          <FolderOpen />
          {SHOW_IN_FOLDER}
        </Button>
      </div>
    </section>
  );
}

/** Stands in for a file that was added on another computer */
export function MissingFile({ name }: { name?: string }) {
  return (
    <section aria-label={name ?? "Missing file"} className={cn(CARD, "bg-warning-soft px-4")}>
      <TriangleAlert aria-hidden className="size-5 shrink-0 text-warning-ink" />
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-semibold [overflow-wrap:anywhere]">{name ? `${name} isn't here` : "The file isn't here"}</p>
        <p className="text-xs text-ink-2">It was saved on another computer. Its name and note are still here.</p>
      </div>
    </section>
  );
}

/** One picture as big as there is room for, more of them in a row. A click opens the system viewer. */
export function Pictures({
  files,
  places,
  onSize,
}: {
  files: StoredFile[];
  places: Record<string, string | null>;
  /** Width and height of a single picture, such as "1440 x 950" */
  onSize: (size: string) => void;
}) {
  const single = files.length === 1;
  return (
    <section aria-label={single ? "Picture" : "Pictures"} className="relative min-h-[190px] flex-1 rounded-2xl bg-well">
      <div
        className={cn(
          "absolute inset-0 flex items-center gap-3 p-5",
          single ? "justify-center" : "overflow-x-auto overflow-y-hidden",
        )}
      >
        {files.map((file) => (
          <Picture key={file.id} file={file} path={places[file.id]} single={single} onSize={onSize} />
        ))}
      </div>
    </section>
  );
}

function Picture({
  file,
  path,
  single,
  onSize,
}: {
  file: StoredFile;
  path: string | null | undefined;
  single: boolean;
  onSize: (size: string) => void;
}) {
  const { url, error } = usePicture(file, path !== undefined);
  if (error !== undefined) {
    return <p role="alert" className="max-w-60 shrink-0 text-center text-xs text-danger-ink">{`Couldn't show ${file.name}. ${errorText(error)}`}</p>;
  }
  if (!url) {
    return (
      <p className="view-state-delayed flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
        <Spinner />
        Opening the picture
      </p>
    );
  }
  return (
    <button
      type="button"
      aria-label={`Open ${file.name}`}
      title="Open in the system viewer"
      onClick={() => path && openFile(path, file.name)}
      className={cn(
        "flex items-center justify-center rounded-xl outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
        single ? "size-full" : "h-full max-h-[280px] shrink-0",
      )}
    >
      <img
        src={url}
        alt={file.name}
        decoding="async"
        draggable={false}
        onLoad={(e) => {
          const { naturalWidth, naturalHeight } = e.currentTarget;
          if (single && naturalWidth) onSize(`${naturalWidth} x ${naturalHeight}`);
        }}
        className="elev-card max-h-full max-w-full rounded-xl object-contain"
      />
    </button>
  );
}
