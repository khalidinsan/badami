import { useEffect, useMemo, useRef, useState } from "react";
import { Code, Download, FileX, Info, Pencil, RotateCw } from "lucide-react";
import { Art } from "@/components/ui/art";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Plate } from "@/components/ui/plate";
import { Spinner } from "@/components/ui/spinner";
import { parentPath } from "@/lib/remoteFiles";
import { serverErrorText } from "@/lib/serverErrors";
import type { FileEntry } from "@/types/server";
import { fileIcon } from "../fileIcon";
import { formatSize } from "../format";
import { FileDialog, Path } from "./FormDialog";

interface PreviewProps {
  entry: FileEntry;
  onEdit: () => void;
  onDownload: () => void;
  onClose: () => void;
}

const closeButton = (onClose: () => void) => (
  <Button data-autofocus="" variant="ghost" onClick={onClose}>
    Close
  </Button>
);
const downloadButton = (onDownload: () => void, main?: boolean) => (
  <Button variant={main ? "default" : "secondary"} onClick={onDownload}>
    <Download />
    Download
  </Button>
);
const editButton = (onEdit: () => void) => (
  <Button onClick={onEdit}>
    <Pencil />
    Edit
  </Button>
);

/** Read something when the dialog opens, and again when the user asks. */
function useLoaded<T>(path: string, read: (path: string) => Promise<T>) {
  const [value, setValue] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const latestRead = useRef(read);
  latestRead.current = read;
  useEffect(() => {
    let open = true;
    setError(null);
    latestRead.current(path).then(
      (found) => open && setValue(found),
      (err) => open && setError(err),
    );
    return () => void (open = false);
  }, [path, attempt]);
  return { value, error, setError, retry: () => setAttempt((n) => n + 1) };
}

const Loading = ({ label }: { label: string }) => (
  <p role="status" className="view-state-delayed flex items-center gap-2 text-[13px] font-medium text-blue-ink">
    <Spinner />
    {label}
  </p>
);

const Failed = ({ title, error, onRetry }: { title: string; error: unknown; onRetry: () => void }) => (
  <div role="alert" className="flex max-w-sm flex-col items-center gap-1 py-4 text-center">
    <Art name="repair" className="size-24" />
    <p className="font-display text-[17px] font-semibold">{title}</p>
    <p className="mb-2 text-[13px] break-words text-ink-2">{serverErrorText(error)}</p>
    <Button size="sm" variant="secondary" onClick={onRetry}>
      <RotateCw />
      Try again
    </Button>
  </div>
);

export function TextPreview({
  entry,
  read,
  onNotText,
  onEdit,
  onDownload,
  onClose,
}: PreviewProps & {
  read: (path: string) => Promise<{ content: string }>;
  /** The server found out that it isn't text */
  onNotText: (reason: string) => void;
}) {
  const { value, error, retry } = useLoaded(entry.path, read);
  const content = value?.content;
  const notText = error !== null && /isn't a UTF-8 text file/.test(serverErrorText(error));
  const latest = useRef(onNotText);
  latest.current = onNotText;
  useEffect(() => {
    if (notText) latest.current(serverErrorText(error));
  }, [notText, error]);

  const lineNumbers = useMemo(() => {
    if (!content) return "";
    // The last line break ends a line, it doesn't start one
    const count = content.replace(/\r?\n$/, "").split("\n").length;
    return Array.from({ length: count }, (_, i) => i + 1).join("\n");
  }, [content]);

  return (
    <FileDialog
      lead={fileIcon(entry)}
      title={entry.name}
      description={<><Path>{parentPath(entry.path)}</Path>, {formatSize(entry.size)}</>}
      onClose={onClose}
      size="xl"
      footer={
        <>
          {closeButton(onClose)}
          {downloadButton(onDownload)}
          {editButton(onEdit)}
        </>
      }
    >
      {content ? (
        <div className="dark relative overflow-hidden rounded-2xl bg-console">
          <CopyButton
            text={content}
            label="Copy the text"
            variant="ghost"
            className="absolute top-2 right-2 z-10 bg-[#24335c] text-white hover:bg-[#2f4173] hover:text-white"
          >
            Copy
          </CopyButton>
          <div
            tabIndex={0}
            aria-label={`Text of ${entry.name}`}
            role="region"
            className="flex max-h-[max(8rem,calc(100dvh-15rem))] min-h-32 animate-[ov-fade-in_160ms_ease-out] overflow-auto py-4 font-mono text-xs leading-5 text-[#dce6ff] outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            {/* One text for all numbers, however long the file is. They are not copied. */}
            <pre aria-hidden className="sticky left-0 h-fit shrink-0 bg-[#0f1937] pr-4 pl-5 text-right text-[#6d80b3] select-none">
              {lineNumbers}
            </pre>
            <pre className="h-fit pr-5">{content}</pre>
          </div>
        </div>
      ) : (
        <div className="grid min-h-40 place-items-center rounded-2xl bg-well p-3">
          {error && !notText ? (
            <Failed title="Couldn't read the file" error={error} onRetry={retry} />
          ) : content === "" ? (
            <p className="text-[13px] text-ink-2">This file is empty.</p>
          ) : (
            <Loading label="Reading the file" />
          )}
        </div>
      )}
    </FileDialog>
  );
}

export function ImagePreview({
  entry,
  read,
  onEdit,
  onDownload,
  onClose,
}: PreviewProps & { read: (path: string) => Promise<{ data: string; mime: string; size: number }> }) {
  const { value: image, error, setError, retry } = useLoaded(entry.path, read);
  const [pixels, setPixels] = useState("");
  const svg = /\.svg$/i.test(entry.name);

  return (
    <FileDialog
      lead={fileIcon(entry)}
      title={entry.name}
      description={
        image && !error ? (
          [pixels, formatSize(image.size)].filter(Boolean).join(", ")
        ) : (
          <>In <Path>{parentPath(entry.path)}</Path></>
        )
      }
      onClose={onClose}
      size="xl"
      footer={
        <>
          {closeButton(onClose)}
          {downloadButton(onDownload, !svg)}
          {svg && editButton(onEdit)}
        </>
      }
    >
      <div className="grid min-h-60 place-items-center rounded-2xl bg-well p-3">
        {error ? (
          <Failed title="Couldn't show the image" error={error} onRetry={retry} />
        ) : !image ? (
          <Loading label="Loading the image" />
        ) : (
          <img
            src={`data:${image.mime};base64,${image.data}`}
            alt={entry.name}
            className="max-h-[calc(100dvh-16rem)] max-w-full animate-[ov-fade-in_160ms_ease-out] object-contain"
            onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) =>
              setPixels(naturalWidth ? `${naturalWidth} x ${naturalHeight}` : "")
            }
            onError={() => setError("The file is damaged, or it isn't the kind of image that its name says.")}
          />
        )}
      </div>
    </FileDialog>
  );
}

/** A file that isn't text, or is too large for the editor. */
export function CannotOpenDialog({
  entry,
  reason,
  onCodeEditor,
  onDownload,
  onClose,
}: {
  entry: FileEntry;
  reason: string;
  onCodeEditor: () => void;
  onDownload: () => void;
  onClose: () => void;
}) {
  return (
    <FileDialog
      lead={<Plate icon={FileX} tone="warning" size="md" />}
      title={`${entry.name} can't be opened here`}
      description={reason}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onCodeEditor}>
            <Code />
            Open in code editor
          </Button>
          {downloadButton(onDownload, true)}
        </>
      }
    >
      <p className="flex items-center gap-2.5 rounded-2xl bg-well px-3.5 py-3 text-[13px] text-ink-2">
        <Info className="size-4 shrink-0" />
        Download it, or try your own code editor.
      </p>
    </FileDialog>
  );
}
