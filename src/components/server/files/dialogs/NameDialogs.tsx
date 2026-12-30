import { useState } from "react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { joinRemotePath } from "@/lib/remoteFiles";
import { nameFromUrl } from "@/lib/serverTransfers";
import type { FileEntry } from "@/types/server";
import { nameProblem } from "../format";
import { Field, FormDialog, Path } from "./FormDialog";

/** Select the name without its extension, ready to type over. */
function selectStem(input: HTMLInputElement, isFolder: boolean) {
  const dot = input.value.lastIndexOf(".");
  input.setSelectionRange(0, dot > 0 && !isFolder ? dot : input.value.length);
}

export function NewEntryDialog({
  kind,
  folder,
  onCreate,
  onClose,
}: {
  kind: "file" | "folder";
  folder: string;
  onCreate: (name: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const clean = name.trim();
  const problem = nameProblem(clean);
  return (
    <FormDialog
      title={`New ${kind}`}
      description={<>In <Path>{folder}</Path></>}
      submitLabel="Create"
      busyLabel="Creating"
      disabled={!clean || !!problem}
      onSubmit={async () => {
        await onCreate(clean);
        toast.success(`Created ${clean}`);
      }}
      onClose={onClose}
    >
      <Field label="Name" htmlFor="entry-name" problem={problem}>
        <Input
          id="entry-name"
          autoFocus
          data-autofocus
          autoComplete="off"
          spellCheck={false}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={kind === "file" ? "index.php" : "public"}
        />
      </Field>
    </FormDialog>
  );
}

export function RenameDialog({
  entry,
  onRename,
  onClose,
}: {
  entry: FileEntry;
  onRename: (name: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const [name, setName] = useState(entry.name);
  // Not trimmed when nothing was typed: a name can end with a space.
  const clean = name === entry.name ? name : name.trim();
  const problem = nameProblem(clean);
  return (
    <FormDialog
      title={`Rename ${entry.name}`}
      submitLabel="Rename"
      busyLabel="Renaming"
      disabled={!clean || !!problem}
      onSubmit={async () => {
        if (clean === entry.name) return;
        await onRename(clean);
        toast.success(`Renamed to ${clean}`);
      }}
      onClose={onClose}
    >
      <Field label="New name" htmlFor="new-name" problem={problem}>
        <Input
          id="new-name"
          autoFocus
          data-autofocus
          autoComplete="off"
          spellCheck={false}
          value={name}
          onFocus={(e) => selectStem(e.target, entry.kind === "directory")}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
    </FormDialog>
  );
}

export function LinkDialog({
  folder,
  onCreate,
  onClose,
}: {
  folder: string;
  onCreate: (name: string, target: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const [target, setTarget] = useState("");
  const [name, setName] = useState("");
  const wanted = target.trim();
  const clean = name.trim();
  const problem = nameProblem(clean);
  return (
    <FormDialog
      title="New symbolic link"
      description={<>In <Path>{folder}</Path>. Opening the link opens what it points to.</>}
      submitLabel="Create"
      busyLabel="Creating"
      disabled={!wanted || !clean || !!problem}
      onSubmit={async () => {
        await onCreate(clean, wanted);
        toast.success(`Created ${clean}`);
      }}
      onClose={onClose}
    >
      <Field label="Points to" htmlFor="link-target" hint="A full path, or one that starts from this folder.">
        <Input
          id="link-target"
          autoFocus
          data-autofocus
          autoComplete="off"
          spellCheck={false}
          className="font-mono text-[13px]"
          value={target}
          onChange={(e) => setTarget(e.target.value)}
          placeholder={joinRemotePath(folder, "releases/12")}
        />
      </Field>
      <Field label="Name of the link" htmlFor="link-name" problem={problem}>
        <Input
          id="link-name"
          autoComplete="off"
          spellCheck={false}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="current"
        />
      </Field>
    </FormDialog>
  );
}

export function DownloadUrlDialog({
  folder,
  onDownload,
  onClose,
}: {
  folder: string;
  onDownload: (url: string, name: string | undefined) => void;
  onClose: () => void;
}) {
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const link = url.trim();
  const clean = name.trim();
  const problem = nameProblem(clean);
  const isLink = /^https?:\/\/[^\s/]+/i.test(link);
  return (
    <FormDialog
      title="Download from a link"
      description={<>The server downloads the file itself, to <Path>{folder}</Path>.</>}
      submitLabel="Download"
      disabled={!isLink || !!problem}
      onSubmit={() => onDownload(link, clean || undefined)}
      onClose={onClose}
    >
      <Field
        label="Link"
        htmlFor="download-url"
        problem={link.length > 8 && !isLink ? "The link has to start with http:// or https://" : null}
      >
        <Input
          id="download-url"
          autoFocus
          data-autofocus
          autoComplete="off"
          spellCheck={false}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://wordpress.org/latest.zip"
        />
      </Field>
      <Field label="Save as" htmlFor="download-name" hint="Leave it empty to use the name in the link." problem={problem}>
        <Input
          id="download-name"
          autoComplete="off"
          spellCheck={false}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={nameFromUrl(link) || "File name"}
        />
      </Field>
    </FormDialog>
  );
}
