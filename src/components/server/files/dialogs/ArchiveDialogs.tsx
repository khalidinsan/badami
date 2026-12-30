import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { baseName, joinRemotePath } from "@/lib/remoteFiles";
import type { FileEntry } from "@/types/server";
import { nameProblem, plural, withoutArchiveEnding } from "../format";
import { numbered } from "../localNames";
import { Field, FormDialog, Path } from "./FormDialog";

const FORMATS = [".zip", ".tar.gz", ".tar", ".gz"] as const;
type Format = (typeof FORMATS)[number];

export function CompressDialog({
  entries,
  folder,
  taken,
  onCompress,
  onClose,
}: {
  entries: FileEntry[];
  folder: string;
  /** Names in the folder */
  taken: ReadonlySet<string>;
  onCompress: (archive: string) => void;
  onClose: () => void;
}) {
  const one = entries.length === 1 ? entries[0] : null;
  const [name, setName] = useState(one ? one.name : folder === "/" ? "archive" : baseName(folder));
  const [format, setFormat] = useState<Format>(".zip");
  const clean = name.trim();
  // gzip alone holds one file.
  const formats = one?.kind === "file" ? FORMATS : FORMATS.filter((f) => f !== ".gz");
  const file = `${clean}${format}`;
  const problem = nameProblem(clean) ?? (taken.has(file) ? `${file} already exists.` : null);
  return (
    <FormDialog
      title={one ? `Compress ${one.name}` : `Compress ${plural(entries.length, "item")}`}
      description={<>The archive goes to <Path>{folder}</Path>.</>}
      submitLabel="Compress"
      disabled={!clean || !!problem}
      onSubmit={() => onCompress(joinRemotePath(folder, file))}
      onClose={onClose}
    >
      <Field label="Name" htmlFor="archive-name" problem={problem} hint={clean ? file : undefined}>
        <Input
          id="archive-name"
          autoFocus
          data-autofocus
          autoComplete="off"
          spellCheck={false}
          value={name}
          onFocus={(e) => e.target.select()}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      <Field label="Format">
        <Segmented
          label="Format"
          value={format}
          onChange={setFormat}
          options={formats.map((value) => ({ value, label: value.slice(1) }))}
        />
      </Field>
    </FormDialog>
  );
}

export function ExtractDialog({
  entry,
  folder,
  taken,
  onExtract,
  onClose,
}: {
  entry: FileEntry;
  /** Where the archive is */
  folder: string;
  /** Names in the folder */
  taken: ReadonlySet<string>;
  onExtract: (toDir: string) => void;
  onClose: () => void;
}) {
  // A single compressed file needs no folder of its own.
  const isSingle = /\.gz$/i.test(entry.name) && !/\.tar\.gz$/i.test(entry.name);
  const [where, setWhere] = useState<"new" | "here">(isSingle ? "here" : "new");
  const [name, setName] = useState(() => {
    const wanted = withoutArchiveEnding(entry.name);
    let n = 1;
    while (taken.has(numbered(wanted, n))) n++;
    return numbered(wanted, n);
  });
  const clean = name.trim();
  const problem = where === "new" ? nameProblem(clean) : null;
  return (
    <FormDialog
      title={`Extract ${entry.name}`}
      description="Badami asks before it replaces a file."
      submitLabel="Extract"
      disabled={where === "new" && (!clean || !!problem)}
      onSubmit={() => onExtract(where === "here" ? folder : joinRemotePath(folder, clean))}
      onClose={onClose}
    >
      <Field label="Extract to" hint={where === "here" ? <Path>{folder}</Path> : undefined}>
        <Segmented
          label="Extract to"
          value={where}
          onChange={setWhere}
          options={[
            { value: "new", label: "A new folder" },
            { value: "here", label: "This folder" },
          ]}
        />
      </Field>
      {where === "new" && (
        <Field label="Name of the folder" htmlFor="extract-name" problem={problem} hint={<Path>{joinRemotePath(folder, clean)}</Path>}>
          <Input
            id="extract-name"
            autoFocus
            data-autofocus
            autoComplete="off"
            spellCheck={false}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
      )}
    </FormDialog>
  );
}
