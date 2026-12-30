import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Copy } from "lucide-react";
import { toast } from "sonner";
import { v4 as uuidv4 } from "uuid";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ErrorState } from "@/components/ui/view-state";
import { toastError } from "@/lib/errors";
import { cancelRemoteTask, checksumRemoteFile } from "@/lib/remoteFiles";
import { serverErrorText } from "@/lib/serverErrors";
import type { FileDetails, FileEntry } from "@/types/server";
import { countKinds, formatSize, fullTime, plural } from "../format";
import { toOctal } from "../permissions";
import { isCounted, type FolderSize } from "../useFolderSizes";
import { FileDialog } from "./FormDialog";

const KINDS: Record<string, string> = { directory: "Folder", symlink: "Symbolic link", file: "File" };

function Row({ label, copy, children }: { label: string; copy?: string; children: ReactNode }) {
  return (
    <div className="flex min-h-8 items-start gap-3 py-1.5 text-[13px]">
      <dt className="w-24 shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 flex-1 break-words">{children}</dd>
      {copy && (
        <Button
          variant="ghost"
          size="icon-xs"
          className="-my-0.5"
          aria-label={`Copy ${label.toLowerCase()}`}
          title="Copy"
          onClick={() =>
            navigator.clipboard.writeText(copy).then(
              () => toast.success("Copied"),
              (err) => toastError("Couldn't copy", err),
            )
          }
        >
          <Copy />
        </Button>
      )}
    </div>
  );
}

interface PropertiesDialogProps {
  entries: FileEntry[];
  sessionId: string;
  /** Null on FTP, where the listing is all there is */
  details: ((path: string) => Promise<FileDetails>) | null;
  sizes: ReadonlyMap<string, FolderSize>;
  onMeasure: (paths: string[]) => void;
  onClose: () => void;
}

export function PropertiesDialog({ entries, sessionId, details, sizes, onMeasure, onClose }: PropertiesDialogProps) {
  const one = entries.length === 1 ? entries[0] : null;
  return (
    <FileDialog
      title={one ? one.name : plural(entries.length, "item")}
      onClose={onClose}
      footer={
        <Button variant="outline" onClick={onClose}>
          Close
        </Button>
      }
    >
      <dl className="divide-y divide-border">
        {one ? (
          <OneEntry entry={one} sessionId={sessionId} details={details} sizes={sizes} onMeasure={onMeasure} />
        ) : (
          <>
            <Row label="Contains">{countKinds(entries)}</Row>
            <SizeRow entries={entries} sizes={sizes} onMeasure={details && onMeasure} />
          </>
        )}
      </dl>
    </FileDialog>
  );
}

function SizeRow({
  entries,
  sizes,
  onMeasure,
}: {
  entries: FileEntry[];
  sizes: ReadonlyMap<string, FolderSize>;
  onMeasure: ((paths: string[]) => void) | null;
}) {
  const folders = entries.filter((e) => e.kind === "directory");
  const known = folders.map((e) => sizes.get(e.path));
  const counted = known.filter(isCounted);
  const files = entries.length - folders.length;
  const bytes =
    entries.reduce((sum, e) => sum + (e.kind === "directory" ? 0 : e.size), 0) +
    counted.reduce((sum, m) => sum + m.size, 0);

  if (counted.length === folders.length) {
    const inside = counted.reduce((sum, m) => sum + m.files, 0);
    const skipped = counted.reduce((sum, m) => sum + m.skipped, 0);
    return (
      <Row label="Size">
        {formatSize(bytes)}
        <span className="text-muted-foreground">
          {folders.length > 0
            ? ` in ${plural(files + inside, "file")} and ${plural(counted.reduce((sum, m) => sum + m.folders, 0), "folder")}`
            : bytes >= 1024 && ` (${bytes.toLocaleString("en-US")} bytes)`}
        </span>
        {skipped > 0 && (
          <span className="block text-xs text-warning-ink">
            {plural(skipped, "item")} couldn&apos;t be read, so {skipped === 1 ? "it isn't" : "they aren't"} counted.
          </span>
        )}
      </Row>
    );
  }
  return (
    <Row label="Size">
      {known.some((size) => size && !isCounted(size)) ? (
        <span role="status" className="flex items-center gap-2">
          <Spinner className="size-3.5 text-primary" />
          Counting
        </span>
      ) : onMeasure ? (
        <Button variant="link" size="xs" className="-ml-1.5" onClick={() => onMeasure(folders.map((e) => e.path))}>
          Calculate
        </Button>
      ) : (
        "Unknown for folders on FTP"
      )}
    </Row>
  );
}

function OneEntry({
  entry,
  sessionId,
  details,
  sizes,
  onMeasure,
}: { entry: FileEntry } & Omit<PropertiesDialogProps, "entries" | "onClose">) {
  const [info, setInfo] = useState<FileDetails | null>(null);
  const [error, setError] = useState<unknown>(null);
  const latestDetails = useRef(details);
  latestDetails.current = details;

  const load = useCallback(() => {
    let open = true;
    setError(null);
    latestDetails.current?.(entry.path).then(
      (found) => open && setInfo(found),
      (err) => open && setError(serverErrorText(err)),
    );
    return () => void (open = false);
  }, [entry.path]);
  useEffect(load, [load]);

  if (error) {
    return <ErrorState compact title="Couldn't read the details" error={error} onRetry={() => void load()} />;
  }

  // What the listing knows is there at once.
  const kind = info?.kind ?? entry.kind;
  const mode = info?.mode ?? entry.mode;
  const owner = info ? { name: info.owner, id: info.uid } : { name: entry.owner, id: null };
  const group = info ? { name: info.group, id: info.gid } : { name: entry.group, id: null };
  const account = ({ name, id }: typeof owner) =>
    id !== null && name && name !== String(id) ? `${name} (${id})` : name || (id === null ? "Unknown" : String(id));
  const loading = details !== null && !info;

  return (
    <>
      <Row label="Kind">{KINDS[kind] ?? kind}</Row>
      <Row label="Path" copy={entry.path}>
        <span className="font-mono text-xs break-all">{entry.path}</span>
      </Row>
      {info?.linkTarget && (
        <Row label="Points to" copy={info.linkTarget}>
          <span className="font-mono text-xs break-all">{info.linkTarget}</span>
          {!info.targetKind && <span className="block text-xs text-danger-ink">Nothing is there.</span>}
        </Row>
      )}
      {info?.realPath && info.realPath !== entry.path && (
        <Row label="Real path" copy={info.realPath}>
          <span className="font-mono text-xs break-all">{info.realPath}</span>
        </Row>
      )}
      <SizeRow entries={[info ? { ...entry, size: info.size } : entry]} sizes={sizes} onMeasure={details && onMeasure} />
      <Row label="Permission">
        {mode === null ? "Unknown" : <span className="font-mono text-xs">{toOctal(mode)}</span>}
        {entry.permissions && <span className="ml-2 font-mono text-xs text-muted-foreground">{entry.permissions}</span>}
      </Row>
      {details && (
        <>
          <Row label="Owner">{account(owner)}</Row>
          <Row label="Group">{account(group)}</Row>
        </>
      )}
      <Row label="Modified">{entry.modified || info ? fullTime(info?.modified ?? entry.modified) : entry.modified_at || "Unknown"}</Row>
      {info && <Row label="Opened">{fullTime(info.accessed)}</Row>}
      {loading && (
        <Row label="More">
          <span role="status" className="flex items-center gap-2 text-muted-foreground">
            <Spinner className="size-3.5" />
            Reading the details
          </span>
        </Row>
      )}
      {details && kind === "file" && <Checksums sessionId={sessionId} path={entry.path} />}
    </>
  );
}

function Checksums({ sessionId, path }: { sessionId: string; path: string }) {
  const [state, setState] = useState<
    { md5: string | null; sha256: string | null } | { taskId: string } | { error: string } | null
  >(null);
  const running = useRef<string | null>(null);
  useEffect(
    () => () => {
      if (running.current) void cancelRemoteTask(running.current).catch(() => {});
    },
    [],
  );

  const start = async () => {
    const taskId = uuidv4();
    running.current = taskId;
    setState({ taskId });
    try {
      const sums = await checksumRemoteFile(sessionId, taskId, path);
      if (running.current === taskId) setState(sums);
    } catch (err) {
      if (running.current === taskId) setState({ error: serverErrorText(err) });
    } finally {
      if (running.current === taskId) running.current = null;
    }
  };
  const stop = () => {
    if (running.current) void cancelRemoteTask(running.current).catch(() => {});
    running.current = null;
    setState(null);
  };

  if (state && "md5" in state) {
    return (
      <>
        {(["md5", "sha256"] as const).map((kind) => (
          <Row key={kind} label={kind === "md5" ? "MD5" : "SHA-256"} copy={state[kind] ?? undefined}>
            <span className="font-mono text-xs break-all">{state[kind] ?? "The server can't calculate it"}</span>
          </Row>
        ))}
      </>
    );
  }
  return (
    <Row label="Checksum">
      {state && "taskId" in state ? (
        <span role="status" className="flex items-center gap-2">
          <Spinner className="size-3.5 text-primary" />
          Reading the whole file
          <Button variant="link" size="xs" onClick={stop}>
            Stop
          </Button>
        </span>
      ) : (
        <>
          <Button variant="link" size="xs" className="-ml-1.5" onClick={() => void start()}>
            Calculate
          </Button>
          {state && (
            <span role="alert" className="block text-xs text-danger-ink">
              {state.error}
            </span>
          )}
        </>
      )}
    </Row>
  );
}
