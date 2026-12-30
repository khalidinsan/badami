import { useEffect, useRef, useState } from "react";
import { Code, Download, FileCode2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/view-state";
import { serverErrorText } from "@/lib/serverErrors";
import type { FileEntry } from "@/types/server";
import { formatSize } from "../format";
import { FileDialog } from "./FormDialog";

interface PreviewProps {
  entry: FileEntry;
  onEdit: () => void;
  onDownload: () => void;
  onClose: () => void;
}

const closeButton = (onClose: () => void) => (
  <Button variant="outline" onClick={onClose}>
    Close
  </Button>
);
const downloadButton = (onDownload: () => void) => (
  <Button variant="secondary" onClick={onDownload}>
    <Download />
    Download
  </Button>
);
const editButton = (onEdit: () => void) => (
  <Button onClick={onEdit}>
    <FileCode2 />
    Edit
  </Button>
);

export function TextPreview({ entry, content, onEdit, onDownload, onClose }: PreviewProps & { content: string }) {
  return (
    <FileDialog
      title={entry.name}
      onClose={onClose}
      className="sm:max-w-[min(48rem,calc(100%-2rem))]"
      footer={
        <>
          {closeButton(onClose)}
          {downloadButton(onDownload)}
          {editButton(onEdit)}
        </>
      }
    >
      {content === "" ? (
        <p className="text-[13px] text-muted-foreground">This file is empty.</p>
      ) : (
        <pre
          tabIndex={0}
          className="rounded-2xl bg-console p-4 font-mono text-xs break-all whitespace-pre-wrap text-[#dce6ff] outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {content}
        </pre>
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
  const [image, setImage] = useState<{ url: string; size: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pixels, setPixels] = useState("");
  const [attempt, setAttempt] = useState(0);
  const latestRead = useRef(read);
  latestRead.current = read;

  useEffect(() => {
    let open = true;
    setError(null);
    latestRead.current(entry.path).then(
      ({ data, mime, size }) => open && setImage({ url: `data:${mime};base64,${data}`, size }),
      (err) => open && setError(serverErrorText(err)),
    );
    return () => void (open = false);
  }, [entry.path, attempt]);

  return (
    <FileDialog
      title={entry.name}
      description={image ? [pixels, formatSize(image.size)].filter(Boolean).join(", ") : undefined}
      onClose={onClose}
      className="sm:max-w-[min(48rem,calc(100%-2rem))]"
      footer={
        <>
          {closeButton(onClose)}
          {downloadButton(onDownload)}
          {/\.svg$/i.test(entry.name) && editButton(onEdit)}
        </>
      }
    >
      <div className="grid min-h-40 place-items-center rounded-2xl bg-well p-3">
        {error ? (
          <ErrorState compact title="Couldn't show the image" error={error} onRetry={() => setAttempt(attempt + 1)} />
        ) : !image ? (
          <LoadingState compact label="Loading the image" />
        ) : (
          <img
            src={image.url}
            alt={entry.name}
            className="max-h-[calc(100dvh-16rem)] max-w-full object-contain"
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
      title={`${entry.name} can't be opened here`}
      description={reason}
      onClose={onClose}
      footer={
        <>
          {closeButton(onClose)}
          <Button variant="secondary" onClick={onCodeEditor}>
            <Code />
            Open in code editor
          </Button>
          <Button onClick={onDownload}>
            <Download />
            Download
          </Button>
        </>
      }
    />
  );
}
