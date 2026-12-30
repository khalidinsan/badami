import { useEffect, useRef, useState } from "react";
import { v4 as uuidv4 } from "uuid";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { cancelRemoteTask } from "@/lib/remoteFiles";
import { serverErrorText } from "@/lib/serverErrors";
import type { FileEntry, FileMeasure } from "@/types/server";
import { countKinds, formatSize, plural } from "../format";
import { isTopLevel, isVeryLarge } from "../protectedPaths";
import { Field, FormDialog, Path } from "./FormDialog";

/** Counting that takes longer than this means that there is a lot to lose. */
const LONG_COUNT_MS = 4000;

interface DeleteDialogProps {
  entries: FileEntry[];
  serverName: string;
  /** Null on FTP, which can't count and only deletes empty folders */
  measure: ((taskId: string, paths: string[]) => Promise<FileMeasure[]>) | null;
  /** Names of files with unsaved changes in the editor */
  unsaved: string[];
  onDelete: () => void | Promise<void>;
  onClose: () => void;
}

type Count =
  | { state: "running" }
  | { state: "long" }
  | { state: "failed"; reason: string }
  | { state: "done"; size: number; files: number; skipped: number };

export function DeleteDialog({ entries, serverName, measure, unsaved, onDelete, onClose }: DeleteDialogProps) {
  const folders = entries.filter((e) => e.kind === "directory");
  const [count, setCount] = useState<Count>({ state: "running" });
  const [typed, setTyped] = useState("");
  const latest = useRef({ measure, paths: entries.map((e) => e.path) });
  const counts = folders.length > 0 && measure !== null;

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
  const onlyLinks = entries.every((e) => e.kind === "symlink");

  return (
    <FormDialog
      title={one ? `Delete ${one.name}?` : `Delete ${plural(entries.length, "item")}?`}
      description={
        one ? (
          <>
            <Path>{one.path}</Path> will be deleted from {serverName}
            {one.kind === "directory" && measure ? ", with everything in it" : ""}. This can&apos;t be undone.
          </>
        ) : (
          <>
            {countKinds(entries)} will be deleted from {serverName}
            {folders.length > 0 && measure ? ", with everything in the folders" : ""}. This can&apos;t be undone.
          </>
        )
      }
      submitLabel="Delete"
      busyLabel="Deleting"
      destructive
      disabled={(counts && count.state === "running") || (careful && typed.trim() !== word)}
      onSubmit={onDelete}
      onClose={onClose}
    >
      {!one && (
        <ul className="max-h-32 overflow-y-auto rounded-2xl bg-well px-4 py-2.5 text-[13px]">
          {entries.slice(0, 100).map((entry) => (
            <li key={entry.path} className="truncate py-0.5">
              {entry.name}
            </li>
          ))}
          {entries.length > 100 && <li className="py-0.5 text-muted-foreground">and {entries.length - 100} more</li>}
        </ul>
      )}
      {counts && (
        <p role="status" className="flex items-center gap-2 text-[13px]">
          {count.state === "running" || count.state === "long" ? (
            <>
              <Spinner className="size-3.5 text-primary" />
              {count.state === "running"
                ? "Counting what will be deleted"
                : "Still counting. There is a lot in it."}
            </>
          ) : count.state === "failed" ? (
            `Couldn't count what is in it. ${count.reason}`
          ) : (
            `In total: ${plural(count.files, "file")}, ${formatSize(count.size)}${count.skipped > 0 ? `, and ${plural(count.skipped, "item")} that can't be read` : ""}`
          )}
        </p>
      )}
      {folders.length > 0 && !measure && (
        <p className="text-[13px]">An FTP server only deletes folders that are empty.</p>
      )}
      {onlyLinks && <p className="text-[13px]">Only the link is deleted. What it points to stays.</p>}
      {unsaved.length > 0 && (
        <p className="text-[13px] text-warning-ink">
          Unsaved changes in {unsaved.join(", ")} will be lost too.
        </p>
      )}
      {careful && (
        <Field label={`Type "${word}" to delete ${one ? "it" : "them"}`} htmlFor="delete-check">
          <Input
            id="delete-check"
            autoFocus
            data-autofocus
            autoComplete="off"
            spellCheck={false}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
        </Field>
      )}
    </FormDialog>
  );
}
