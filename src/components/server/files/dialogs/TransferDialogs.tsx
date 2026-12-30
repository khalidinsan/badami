import { Copy, FolderInput, PackageOpen, Upload, Download } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Plate, renderIcon, type IconLike } from "@/components/ui/plate";
import { baseName } from "@/lib/remoteFiles";
import type { FileTask } from "@/types/server";
import { fileIcon } from "../fileIcon";
import { plural } from "../format";
import type { ConflictAnswer, PendingConflict } from "../useFileActions";
import type { PendingUpload } from "../useFileUploads";
import { FileDialog, Path } from "./FormDialog";

const REPLACING: Partial<Record<FileTask["kind"], string>> = {
  copy: "Replacing deletes what is there, for a folder with everything in it.",
  move: "Replacing deletes what is there, for a folder with everything in it.",
  extract: "Replacing overwrites files with the same name. Other files in a folder stay.",
  downloadUrl: "Replacing overwrites the file.",
};
const LEADS: Partial<Record<FileTask["kind"], IconLike>> = {
  copy: Copy,
  move: FolderInput,
  extract: PackageOpen,
  downloadUrl: Download,
};

function NameRow({ name, folder, title, mark }: { name: string; folder?: boolean; title?: string; mark?: "exists" | "new" }) {
  return (
    <li className="flex min-h-8 items-center gap-2.5 text-[13px] [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-ink-2">
      {renderIcon(fileIcon({ name, kind: folder ? "directory" : "file" }))}
      <span className="min-w-0 flex-1 truncate" title={title}>
        {name}
      </span>
      {mark === "exists" && <Badge variant="warning">Already exists</Badge>}
      {mark === "new" && <Badge>New</Badge>}
    </li>
  );
}

const LIST = "max-h-52 overflow-y-auto rounded-2xl bg-well px-4 py-2";

/** The server joins the names, so they are only taken apart when each one is known. */
function takenNames(task: FileTask, text: string): { names: string[]; more: string } | null {
  if (!("paths" in task)) return null;
  const known = new Set(task.paths.map(baseName));
  const [, list, more = ""] = /^(.*?)( and \d+ more)?$/s.exec(text)!;
  const names = list.split(", ");
  return names.every((name) => known.has(name)) ? { names, more: more.trim() } : null;
}

/** Some names are taken in the folder that a task writes to. */
export function ConflictDialog({ conflict, serverName }: { conflict: PendingConflict; serverName: string }) {
  const { task, names: text, answer } = conflict;
  const folder = "toDir" in task ? task.toDir : "";
  const several = "paths" in task && task.paths.length > 1;
  const taken = takenNames(task, text);
  const canKeepBoth = task.kind === "copy" || task.kind === "move";
  const choice = (value: ConflictAnswer, label: string, variant: "danger" | "secondary" | "default") => (
    <Button variant={variant} onClick={() => answer(value)}>
      {label}
    </Button>
  );
  return (
    <FileDialog
      lead={<Plate icon={LEADS[task.kind] ?? Copy} tone="warning" size="md" />}
      title={several ? "Some names are taken" : "This name is taken"}
      description={<>In <Path>{folder}</Path> on {serverName}.</>}
      keep
      onClose={() => answer(null)}
      footer={
        <>
          <Button variant="ghost" onClick={() => answer(null)}>
            Cancel
          </Button>
          {canKeepBoth && several && choice("skip", "Skip", "secondary")}
          {choice("replace", "Replace", "danger")}
          {canKeepBoth && choice("keepBoth", "Keep both", "default")}
        </>
      }
    >
      {taken ? (
        <ul className={LIST}>
          {taken.names.map((name) => (
            <NameRow key={name} name={name} mark="exists" />
          ))}
          {taken.more && <li className="py-1.5 text-[13px] text-muted-foreground">{taken.more}</li>}
        </ul>
      ) : (
        <p className="rounded-2xl bg-well px-4 py-3 text-[13px] break-words">{text}</p>
      )}
      <p className="text-[13px] text-ink-2">{REPLACING[task.kind]}</p>
    </FileDialog>
  );
}

export function UploadDialog({
  upload,
  serverName,
  onConfirm,
  onClose,
}: {
  upload: PendingUpload;
  serverName: string;
  onConfirm: (conflict: "replace" | "skip") => void;
  onClose: () => void;
}) {
  const { files, existing, folder } = upload;
  const conflicts = existing.size;
  const folders = files.some((f) => f.is_dir);
  const count = plural(files.length, folders ? "item" : "file");
  // Skipping everything uploads nothing. A folder can still have new files.
  const canSkip = conflicts > 0 && files.some((f) => f.is_dir || !existing.has(f.name));
  return (
    <FileDialog
      lead={<Plate icon={Upload} tone={conflicts > 0 ? "warning" : "blue"} size="md" />}
      title={
        conflicts > 0
          ? `${plural(conflicts, folders ? "name" : "file")} already ${conflicts === 1 ? "exists" : "exist"}`
          : `Upload ${count}?`
      }
      description={<>{conflicts > 0 ? "Uploading to" : "To"} <Path>{folder}</Path> on {serverName}.</>}
      keep
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          {conflicts > 0 ? (
            <>
              <Button variant="danger" onClick={() => onConfirm("replace")}>
                Replace
              </Button>
              {canSkip && <Button onClick={() => onConfirm("skip")}>Skip existing</Button>}
            </>
          ) : (
            <Button data-autofocus="" onClick={() => onConfirm("replace")}>
              Upload
            </Button>
          )}
        </>
      }
    >
      <ul className={LIST}>
        {files.map((file) => (
          <NameRow
            key={file.path}
            name={file.name}
            folder={file.is_dir}
            title={file.path}
            mark={existing.has(file.name) ? "exists" : conflicts > 0 ? "new" : undefined}
          />
        ))}
      </ul>
      {conflicts > 0 && <p className="text-[13px] text-ink-2">Replacing overwrites the files on the server.</p>}
    </FileDialog>
  );
}
