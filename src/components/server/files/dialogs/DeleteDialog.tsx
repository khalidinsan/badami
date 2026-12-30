import { useEffect, useRef, useState, type ReactNode } from "react";
import { Folder, Link2, Trash2, TriangleAlert } from "lucide-react";
import { v4 as uuidv4 } from "uuid";
import { useTabActive } from "@/components/layout/TabActive";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Collapse, RollingNumber, showFirstError } from "@/components/ui/motion";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import { Plate, renderIcon } from "@/components/ui/plate";
import { Spinner } from "@/components/ui/spinner";
import { cancelRemoteTask } from "@/lib/remoteFiles";
import { explainRefusal, serverErrorText } from "@/lib/serverErrors";
import type { FileEntry, FileMeasure } from "@/types/server";
import { fileIcon } from "../fileIcon";
import { countKinds, formatSize, plural } from "../format";
import { isTopLevel, isVeryLarge } from "../protectedPaths";

/** Counting that takes longer than this means that there is a lot to lose. */
const LONG_COUNT_MS = 4000;

type DeletedEntry = Pick<FileEntry, "name" | "path" | "kind">;

interface DeleteDialogProps {
  entries: DeletedEntry[];
  serverName: string;
  username?: string;
  /** Null on FTP, which can't count and only deletes empty folders */
  measure: ((taskId: string, paths: string[]) => Promise<FileMeasure[]>) | null;
  /** Names of files with unsaved changes in the editor */
  unsaved: string[];
  /** Throw to keep the question open with the reason. */
  onDelete: () => void | Promise<void>;
  onClose: () => void;
}

type Count =
  | { state: "running" }
  | { state: "long" }
  | { state: "failed"; reason: string }
  | { state: "done"; size: number; files: number; skipped: number };

const WELL = "flex min-h-11 items-center justify-center gap-2 rounded-2xl bg-well px-4 py-2.5 text-center text-[13px]";

/** Looks like every other question, but it counts first, and asks for the name when a lot would go. */
export function DeleteDialog({ entries, serverName, username, measure, unsaved, onDelete, onClose }: DeleteDialogProps) {
  const { isActive } = useTabActive();
  const folders = entries.filter((e) => e.kind === "directory");
  const [count, setCount] = useState<Count>({ state: "running" });
  const [typed, setTyped] = useState("");
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const latest = useRef({ measure, paths: entries.map((e) => e.path) });
  const root = useRef<HTMLFormElement>(null);
  const mounted = useRef(true);
  const counts = folders.length > 0 && measure !== null;

  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);

  useEffect(() => {
    if (!counts) return;
    const taskId = uuidv4();
    let open = true;
    const timer = setTimeout(() => setCount({ state: "long" }), LONG_COUNT_MS);
    latest.current.measure!(taskId, latest.current.paths)
      .then(
        (found) =>
          open &&
          setCount({
            state: "done",
            size: found.reduce((sum, m) => sum + m.size, 0),
            files: found.reduce((sum, m) => sum + m.files, 0),
            skipped: found.reduce((sum, m) => sum + m.skipped, 0),
          }),
        (err) => open && setCount({ state: "failed", reason: serverErrorText(err) }),
      )
      .finally(() => clearTimeout(timer));
    return () => {
      open = false;
      clearTimeout(timer);
      void cancelRemoteTask(taskId).catch(() => {});
    };
  }, [counts]);

  const one = entries.length === 1 ? entries[0] : null;
  const careful =
    folders.some((e) => isTopLevel(e.path)) ||
    (counts && (count.state === "long" || (count.state === "done" && isVeryLarge(count))));
  const word = one ? one.name : `delete ${entries.length}`;
  const wrongWord = careful && typed.trim() !== word;
  const waiting = counts && count.state === "running";
  const onlyLinks = entries.every((e) => e.kind === "symlink");

  // The field appears while the question is open, so it takes the cursor then.
  const fieldRef = useRef<HTMLInputElement>(null);
  // Not before the dialog holds the focus: it would lose it to the menu that opened it
  const holdsFocus = useRef(false);
  useEffect(() => {
    if (careful && holdsFocus.current) fieldRef.current?.focus();
  }, [careful]);

  const submit = async () => {
    if (busy || waiting) return;
    if (wrongWord) {
      setTried(true);
      requestAnimationFrame(() => showFirstError(root.current));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onDelete();
      if (mounted.current) onClose();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };

  let well: ReactNode = null;
  if (counts) {
    well = (
      <div role="status" className={WELL}>
        {count.state === "running" || count.state === "long" ? (
          <>
            <Spinner className="text-blue-ink" />
            <span className="font-semibold text-blue-ink">
              {count.state === "running" ? "Counting what will be deleted" : "Still counting. There is a lot in it."}
            </span>
          </>
        ) : count.state === "failed" ? (
          <span className="text-ink-2">Couldn&apos;t count what is in it. {count.reason}</span>
        ) : (
          <>
            <Folder className="size-4 shrink-0 fill-primary text-primary" />
            <span className="font-semibold">
              <RollingNumber value={count.files} format={(n) => plural(n, "file")} />, {formatSize(count.size)}
              {count.skipped > 0 && `, and ${plural(count.skipped, "item")} that can't be read`}
            </span>
          </>
        )}
      </div>
    );
  } else if (folders.length > 0) {
    well = <p className={WELL}>An FTP server only deletes folders that are empty.</p>;
  }

  const refusal = error !== null ? explainRefusal(error, { username }) : null;
  const everything = folders.length > 0 && measure !== null;
  const verb = `Delete ${one ? (one.kind === "directory" ? "folder" : one.kind === "symlink" ? "link" : "file") : plural(entries.length, "item")}`;
  return (
    <AlertDialog open={isActive} onOpenChange={(open) => !open && !busy && onClose()}>
      <AlertDialogContent
        className="gap-0 overflow-hidden p-0"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          holdsFocus.current = true;
          (fieldRef.current ?? root.current?.querySelector<HTMLElement>("[data-safe]"))?.focus();
        }}
        // The list takes the focus back
        onCloseAutoFocus={(e) => e.preventDefault()}
      >
        <form
          ref={root}
          noValidate
          className="flex min-h-0 flex-col px-6 pt-6 pb-5 text-center"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <Plate icon={careful ? TriangleAlert : Trash2} tone="danger" size="lg" className="motion-mark mx-auto" />
          <AlertDialogTitle className="mt-4 shrink-0">
            {one ? `Delete ${one.name}?` : `Delete ${plural(entries.length, "item")}?`}
          </AlertDialogTitle>
          <div className="-mx-6 min-h-0 space-y-3 overflow-y-auto px-6">
            <AlertDialogDescription className="pt-2">
              {one
                ? one.kind === "directory"
                  ? `${everything ? "With everything in it, from" : "From"} ${serverName}. You can't undo this.`
                  : `It is deleted from ${serverName}. You can't undo this.`
                : `${countKinds(entries as FileEntry[])}${everything ? ", with everything in the folders" : ""}, from ${serverName}. You can't undo this.`}
            </AlertDialogDescription>
            {one && <p className="font-mono text-xs break-all text-ink-2">{one.path}</p>}
            {!one && (
              <ul className="max-h-32 overflow-y-auto rounded-2xl bg-well px-4 py-2 text-left text-[13px]">
                {entries.slice(0, 100).map((entry) => (
                  <li key={entry.path} className="flex min-h-7 items-center gap-2.5 [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-ink-2">
                    {renderIcon(fileIcon(entry))}
                    <span className="truncate">{entry.name}</span>
                  </li>
                ))}
                {entries.length > 100 && <li className="py-1 text-muted-foreground">and {entries.length - 100} more</li>}
              </ul>
            )}
            {well}
            {onlyLinks && (
              <Notice tone="blue" icon={Link2} title="Only the link is deleted" className="text-left">
                What it points to stays.
              </Notice>
            )}
            {unsaved.length > 0 && (
              <Notice tone="warning" title={`Unsaved changes in ${unsaved.join(", ")} are lost too`} className="text-left" />
            )}
            <Collapse open={careful}>
              <Field
                label={`Type "${word}" to delete ${one ? "it" : "them"}`}
                error={tried && wrongWord && `Type ${word}, exactly like this`}
                className="px-0.5 pb-0.5 text-left"
              >
                {(c) => (
                  <Input
                    {...c}
                    ref={fieldRef}
                    autoComplete="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    value={typed}
                    placeholder={word}
                    onChange={(e) => setTyped(e.target.value)}
                  />
                )}
              </Field>
            </Collapse>
          </div>
          <NoticeSlot className="pt-3">
            {refusal && (
              <Notice title="Couldn't delete it" raw={refusal.raw} className="text-left">
                {refusal.text}
              </Notice>
            )}
          </NoticeSlot>
          <div className="mt-5 flex shrink-0 gap-2.5">
            <Button
              type="button"
              data-safe=""
              variant="neutral"
              className="h-10 min-w-0 flex-1"
              disabled={busy}
              onClick={onClose}
            >
              {one ? "Keep it" : "Keep them"}
            </Button>
            <Button type="submit" variant="danger" className="h-10 min-w-0 flex-1" loading={busy} disabled={waiting}>
              {busy ? "Deleting" : verb}
            </Button>
          </div>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}
