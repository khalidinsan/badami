import { useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Info, Unlink } from "lucide-react";
import { v4 as uuidv4 } from "uuid";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { cancelRemoteTask, checksumRemoteFile } from "@/lib/remoteFiles";
import { explainRefusal, serverErrorText } from "@/lib/serverErrors";
import type { FileDetails, FileEntry } from "@/types/server";
import { countKinds, formatSize, fullTime, plural } from "../format";
import { toOctal } from "../permissions";
import { isCounted, isCounting, type FolderSize } from "../useFolderSizes";
import { FileDialog, UsernameContext } from "./FormDialog";

const KINDS: Record<string, string> = { directory: "Folder", symlink: "Symbolic link", file: "File" };

/** `aside` is the exact or technical form of the value, at the right. */
function Row({ label, copy, aside, children }: { label: string; copy?: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-9 items-center gap-3 py-1 text-[13px]">
      <dt className="w-24 shrink-0 self-start py-[5px] text-muted-foreground">{label}</dt>
      <dd className="min-w-0 flex-1 break-words">{children}</dd>
      {aside && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{aside}</span>}
      {copy && <CopyButton text={copy} label={`Copy ${label.toLowerCase()}`} size="icon-xs" />}
    </div>
  );
}

/** Stands in for a value that is on its way, as high as the value */
const Waiting = ({ className }: { className: string }) => <Skeleton className={`h-3.5 ${className}`} />;

const Ready = ({ children }: { children: ReactNode }) => (
  <span className="animate-[ov-fade-in_200ms_ease-out]">{children}</span>
);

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
      lead={Info}
      title="Properties"
      description={one ? one.name : plural(entries.length, "item")}
      onClose={onClose}
      footer={
        <Button data-autofocus="" variant="ghost" onClick={onClose}>
          Close
        </Button>
      }
    >
      <dl>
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
      <Row label="Size" aside={folders.length === 0 && bytes >= 1024 && `${bytes.toLocaleString("en-US")} bytes`}>
        {formatSize(bytes)}
        {folders.length > 0 && (
          <span className="text-muted-foreground">
            {` in ${plural(files + inside, "file")} and ${plural(counted.reduce((sum, m) => sum + m.folders, 0), "folder")}`}
          </span>
        )}
        {skipped > 0 && (
          <span className="block text-xs text-warning-ink">
            {plural(skipped, "item")} couldn&apos;t be read, so {skipped === 1 ? "it isn't" : "they aren't"} counted.
          </span>
        )}
      </Row>
    );
  }
  const failure = known.find((size) => size && "failed" in size);
  return (
    <Row label="Size">
      {known.some(isCounting) ? (
        <span role="status" className="flex items-center gap-2 font-semibold text-blue-ink">
          <Spinner className="size-3.5" />
          Counting
        </span>
      ) : onMeasure ? (
        <Button variant="link" size="xs" className="-ml-1.5" onClick={() => onMeasure(folders.map((e) => e.path))}>
          {failure ? "Try again" : "Calculate"}
          {failure && "failed" in failure && (
            <span className="font-normal text-danger-ink">Couldn&apos;t count it. {failure.failed}</span>
          )}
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
  const username = useContext(UsernameContext);
  const latestDetails = useRef(details);
  latestDetails.current = details;

  const load = useCallback(() => {
    let open = true;
    setError(null);
    latestDetails.current?.(entry.path).then(
      (found) => open && setInfo(found),
      (err) => open && setError(err),
    );
    return () => void (open = false);
  }, [entry.path]);
  useEffect(load, [load]);

  // What the listing knows is there at once.
  const kind = info?.kind ?? entry.kind;
  const mode = info?.mode ?? entry.mode;
  const owner = info ? { name: info.owner, id: info.uid } : { name: entry.owner, id: null };
  const group = info ? { name: info.group, id: info.gid } : { name: entry.group, id: null };
  const account = ({ name, id }: typeof owner) => name || (id === null ? "Unknown" : String(id));
  const accountId = ({ name, id }: typeof owner) => id !== null && name !== String(id) && id;
  const loading = details !== null && !info && error === null;
  const refusal = error !== null ? explainRefusal(error, { username, action: "read" }) : null;

  return (
    <>
      <Row label="Kind">{KINDS[kind] ?? kind}</Row>
      <Row label="Path" copy={entry.path}>
        <span className="font-mono text-xs break-all">{entry.path}</span>
      </Row>
      {info?.linkTarget && (
        <Row label="Points to" copy={info.linkTarget}>
          <span className="font-mono text-xs break-all">{info.linkTarget}</span>
        </Row>
      )}
      {info?.linkTarget && !info.targetKind && (
        <Notice tone="warning" icon={Unlink} title="Nothing is there" className="my-1" />
      )}
      {info?.realPath && info.realPath !== entry.path && (
        <Row label="Real path" copy={info.realPath}>
          <span className="font-mono text-xs break-all">{info.realPath}</span>
        </Row>
      )}
      <SizeRow entries={[info ? { ...entry, size: info.size } : entry]} sizes={sizes} onMeasure={details && onMeasure} />
      <Row label="Permissions" aside={entry.permissions && <span className="font-mono">{entry.permissions}</span>}>
        {mode === null ? "Unknown" : <span className="font-mono text-xs">{toOctal(mode)}</span>}
      </Row>
      <Row label="Modified">
        {entry.modified || info ? fullTime(info?.modified ?? entry.modified) : entry.modified_at || "Unknown"}
      </Row>
      {details && (
        <>
          <Row label="Owner" aside={accountId(owner)}>
            {loading && !entry.owner ? <Waiting className="w-24" /> : account(owner)}
          </Row>
          <Row label="Group" aside={accountId(group)}>
            {loading && !entry.group ? <Waiting className="w-20" /> : account(group)}
          </Row>
          {(loading || info) && (
            <Row label="Opened">
              {info ? <Ready>{fullTime(info.accessed)}</Ready> : <Waiting className="w-40" />}
            </Row>
          )}
          {loading && <span role="status" className="sr-only">Reading the details</span>}
        </>
      )}
      {details && kind === "file" && <Checksums sessionId={sessionId} path={entry.path} />}
      <NoticeSlot className="pt-2">
        {refusal && (
          <Notice
            title="Couldn't read the details"
            raw={refusal.raw}
            action={
              <Button size="xs" variant="ghost" className="text-blue-ink" onClick={() => void load()}>
                Try again
              </Button>
            }
          >
            {refusal.text}
          </Notice>
        )}
      </NoticeSlot>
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
        <span role="status" className="flex items-center gap-2 font-semibold text-blue-ink">
          <Spinner className="size-3.5" />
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
