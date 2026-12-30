import { FileUp, Folder } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { FileTask } from "@/types/server";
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

/** Some names are taken in the folder that a task writes to. */
export function ConflictDialog({ conflict, serverName }: { conflict: PendingConflict; serverName: string }) {
  const { task, names, answer } = conflict;
  const folder = "toDir" in task ? task.toDir : "";
  const several = "paths" in task && task.paths.length > 1;
  const choice = (value: ConflictAnswer, label: string, variant: "destructive" | "secondary" | "default") => (
    <Button variant={variant} onClick={() => answer(value)}>
      {label}
    </Button>
  );
  return (
    <FileDialog
      title={several ? "Some names are taken" : "This name is taken"}
      description={
        <>
          In <Path>{folder}</Path> on {serverName}. {REPLACING[task.kind]}
        </>
      }
      keep
      onClose={() => answer(null)}
      footer={
        <>
          <Button variant="outline" onClick={() => answer(null)}>
            Cancel
          </Button>
          {(task.kind === "copy" || task.kind === "move") && (
            <>
              {several && choice("skip", "Skip", "secondary")}
              {choice("replace", "Replace", "destructive")}
              {choice("keepBoth", "Keep both", "default")}
            </>
          )}
          {(task.kind === "extract" || task.kind === "downloadUrl") && choice("replace", "Replace", "destructive")}
        </>
      }
    >
      <p className="rounded-2xl bg-well px-4 py-3 text-[13px] break-words">{names}</p>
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
      title={
        conflicts > 0
          ? `${plural(conflicts, folders ? "name" : "file")} already ${conflicts === 1 ? "exists" : "exist"}`
          : `Upload ${count}?`
      }
      description={
        <>
          {conflicts > 0 && "Replacing overwrites the files on the server. "}
          Uploading to <Path>{folder}</Path> on {serverName}.
        </>
      }
      keep
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          {canSkip && (
            <Button variant="secondary" onClick={() => onConfirm("skip")}>
              Skip existing
            </Button>
          )}
          <Button variant={conflicts > 0 ? "destructive" : "default"} onClick={() => onConfirm("replace")}>
            {conflicts > 0 ? "Replace" : "Upload"}
          </Button>
        </>
      }
    >
      <ul className="max-h-48 overflow-y-auto rounded-2xl bg-well px-4 py-2.5">
        {files.map((file) => (
          <li key={file.path} className="flex items-center gap-2 py-1 text-[13px]">
            {file.is_dir ? (
              <Folder className="size-3.5 shrink-0 fill-primary text-primary" />
            ) : (
              <FileUp className="size-3.5 shrink-0 text-blue-ink" />
            )}
            <span className="min-w-0 flex-1 truncate" title={file.path}>
              {file.name}
            </span>
            {existing.has(file.name) && (
              <span className="shrink-0 text-xs text-warning-ink">Already exists</span>
            )}
          </li>
        ))}
      </ul>
    </FileDialog>
  );
}
