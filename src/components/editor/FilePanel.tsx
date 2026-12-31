import { useRef, useState, type FormEvent } from "react";
import { filenameFromURL } from "@blocknote/core";
import { useBlockNoteEditor } from "@blocknote/react";
import { FileUp, ImageUp, Link as LinkIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import { Plate } from "@/components/ui/plate";
import { Segmented } from "@/components/ui/segmented";
import { Spinner } from "@/components/ui/spinner";
import { errorText } from "@/lib/errors";
import { FloatingBox } from "./FloatingBox";
import { withScheme } from "./LinkMenus";
import { holdWindow } from "./systemDialog";

const WORDS: Record<string, { a: string; what: string }> = {
  image: { a: "an image", what: "image" },
  video: { a: "a video", what: "video" },
  audio: { a: "a sound", what: "sound" },
  file: { a: "a file", what: "file" },
};

/** Choose what a block shows: a file from this computer, or something from a link. */
export function FilePanel({ blockId, onDone }: { blockId: string; onDone?: () => void }) {
  const editor = useBlockNoteEditor<any, any, any>();
  const block = editor.getBlock(blockId);
  const canUpload = editor.uploadFile !== undefined;
  const [tab, setTab] = useState<"file" | "link">(canUpload ? "file" : "link");
  const [reading, setReading] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ name: string; reason: string } | null>(null);
  const [url, setUrl] = useState("");
  const input = useRef<HTMLInputElement>(null);
  if (!block) return null;

  const { a, what } = WORDS[block.type] ?? WORDS.file;
  const accept: string[] = editor.schema.blockSpecs[block.type]?.implementation.meta?.fileBlockAccept ?? [];

  const read = async (file: File) => {
    setReading(file.name);
    setFailure(null);
    try {
      const result = await editor.uploadFile!(file, blockId);
      editor.updateBlock(blockId, typeof result === "string" ? { props: { name: file.name, url: result } } : result);
      onDone?.();
    } catch (err) {
      console.error(`Couldn't read ${file.name}`, err);
      setFailure({ name: file.name, reason: errorText(err) });
      setReading(null);
    }
  };
  const addLink = (e: FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!url.trim()) return;
    const address = withScheme(url.trim());
    editor.updateBlock(blockId, { props: { name: filenameFromURL(address), url: address } });
    onDone?.();
  };

  return (
    <div className="p-1.5" onKeyDown={(e) => e.key !== "Escape" && e.stopPropagation()}>
      {canUpload && (
        <Segmented
          label="Where it is"
          value={tab}
          onChange={setTab}
          options={[
            { value: "file", label: "From this computer" },
            { value: "link", label: "From a link" },
          ]}
          className="mb-2.5 flex bg-track shadow-none! *:flex-1 *:justify-center"
        />
      )}
      {tab === "file" ? (
        <>
          <input
            ref={input}
            type="file"
            hidden
            accept={accept.join(",")}
            onChange={(e) => {
              void holdWindow(false);
              const file = e.target.files?.[0];
              // The same one can be chosen again
              e.target.value = "";
              if (file) void read(file);
            }}
          />
          <button
            type="button"
            disabled={!!reading}
            onClick={() => {
              void holdWindow(true);
              // React has no event for this on a field
              input.current?.addEventListener("cancel", () => void holdWindow(false), { once: true });
              input.current?.click();
            }}
            className="flex min-h-32 w-full flex-col items-center justify-center gap-1 rounded-2xl border-[1.5px] border-dashed border-input px-4 py-5 text-[13px] outline-none hover:border-primary hover:bg-blue-soft/40 focus-visible:ring-2 focus-visible:ring-ring"
          >
            {reading ? (
              <>
                <Spinner className="mb-2 size-5 text-primary" />
                <span className="font-semibold">Adding the {what}</span>
                <span className="max-w-full truncate text-xs text-muted-foreground">{reading}</span>
              </>
            ) : (
              <>
                <Plate icon={block.type === "image" ? ImageUp : FileUp} size="md" className="mb-1.5" />
                <span className="font-semibold">Choose {a}</span>
                {block.type === "image" && (
                  <span className="text-xs text-muted-foreground">Or drop it on the page</span>
                )}
              </>
            )}
          </button>
        </>
      ) : (
        <form onSubmit={addLink} className="flex items-center gap-1.5">
          <div className="relative flex-1">
            <LinkIcon aria-hidden className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              autoFocus
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              aria-label={`Link of the ${what}`}
              placeholder="Paste a link"
              className="pl-9"
            />
          </div>
          <Button type="submit" disabled={!url.trim()}>
            Add
          </Button>
        </form>
      )}
      <NoticeSlot className="pt-2">
        {failure && <Notice title={`Couldn't read ${failure.name}`}>{failure.reason}</Notice>}
      </NoticeSlot>
    </div>
  );
}

/** The panel at its block, above the whole window */
export function FloatingFilePanel({ blockId }: { blockId: string }) {
  const editor = useBlockNoteEditor<any, any, any>();
  return (
    <FloatingBox
      rect={() => editor.domElement?.querySelector(`[data-id="${CSS.escape(blockId)}"]`)?.getBoundingClientRect()}
      width={320}
      room={240}
      role="dialog"
      aria-label="Add a file"
      // For React it is inside the editor
      onMouseDown={(e) => e.stopPropagation()}
    >
      <FilePanel blockId={blockId} />
    </FloatingBox>
  );
}
