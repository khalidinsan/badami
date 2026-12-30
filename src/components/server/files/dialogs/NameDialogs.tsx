import { useState } from "react";
import { CloudDownload, FilePlus, FolderPlus, Link2, TextCursorInput } from "lucide-react";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { joinRemotePath, parentPath } from "@/lib/remoteFiles";
import { nameFromUrl } from "@/lib/serverTransfers";
import type { FileEntry } from "@/types/server";
import { nameProblem } from "../format";
import { FormDialog, Path } from "./FormDialog";

const TYPED = { autoComplete: "off", autoCapitalize: "off", spellCheck: false } as const;

/** What is wrong with a name. An empty one only counts once the form was sent. */
const nameError = (name: string, tried: boolean) => nameProblem(name) ?? (tried && !name && "Enter a name");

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
  return (
    <FormDialog
      lead={kind === "file" ? FilePlus : FolderPlus}
      title={`Create a ${kind}`}
      description={<>In <Path>{folder}</Path></>}
      submitLabel={`Create ${kind}`}
      busyLabel="Creating"
      invalid={!!nameError(clean, true)}
      onSubmit={async () => void (await onCreate(clean))}
      onClose={onClose}
    >
      {(tried) => (
        <Field label="Name" error={nameError(clean, tried)}>
          {(c) => (
            <Input
              {...c}
              {...TYPED}
              data-autofocus=""
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={kind === "file" ? "index.php" : "public"}
            />
          )}
        </Field>
      )}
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
  return (
    <FormDialog
      lead={TextCursorInput}
      title={`Rename ${entry.name}`}
      description={<>In <Path>{parentPath(entry.path)}</Path></>}
      submitLabel="Rename"
      busyLabel="Renaming"
      invalid={!!nameError(clean, true)}
      onSubmit={async () => {
        if (clean !== entry.name) await onRename(clean);
      }}
      onClose={onClose}
    >
      {(tried) => (
        <Field label="New name" error={nameError(clean, tried)}>
          {(c) => (
            <Input
              {...c}
              {...TYPED}
              data-autofocus={entry.kind === "directory" ? "all" : "stem"}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Field>
      )}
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
  return (
    <FormDialog
      lead={Link2}
      title="Create a symbolic link"
      description={<>In <Path>{folder}</Path>. Opening it opens what it points to.</>}
      submitLabel="Create link"
      busyLabel="Creating"
      invalid={!wanted || !!nameError(clean, true)}
      onSubmit={async () => void (await onCreate(clean, wanted))}
      onClose={onClose}
    >
      {(tried) => (
        <>
          <Field
            label="Points to"
            hint="A full path, or one that starts from this folder"
            error={tried && !wanted && "Enter where the link leads"}
          >
            {(c) => (
              <Input
                {...c}
                {...TYPED}
                data-autofocus=""
                className="font-mono text-[13px]"
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                placeholder={joinRemotePath(folder, "releases/12")}
              />
            )}
          </Field>
          <Field label="Name of the link" error={nameError(clean, tried)}>
            {(c) => <Input {...c} {...TYPED} value={name} onChange={(e) => setName(e.target.value)} placeholder="current" />}
          </Field>
        </>
      )}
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
      lead={CloudDownload}
      title="Download from a link"
      description={<>The server downloads it to <Path>{folder}</Path>.</>}
      submitLabel="Download"
      invalid={!isLink || !!problem}
      onSubmit={() => onDownload(link, clean || undefined)}
      onClose={onClose}
    >
      {(tried) => (
        <>
          <Field
            label="Link"
            error={
              !isLink &&
              (link.length > 8 || (tried && link)
                ? "The link has to start with http:// or https://"
                : tried && "Enter a link")
            }
          >
            {(c) => (
              <Input
                {...c}
                {...TYPED}
                data-autofocus=""
                className="font-mono text-[13px]"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://wordpress.org/latest.zip"
              />
            )}
          </Field>
          <Field label="Save as" optional hint="Leave it empty to use the name in the link" error={problem}>
            {(c) => (
              <Input
                {...c}
                {...TYPED}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={nameFromUrl(link) || "File name"}
              />
            )}
          </Field>
        </>
      )}
    </FormDialog>
  );
}
