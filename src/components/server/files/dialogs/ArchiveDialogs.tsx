import { useState } from "react";
import { Package, PackageOpen } from "lucide-react";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Collapse } from "@/components/ui/motion";
import { Segmented } from "@/components/ui/segmented";
import { baseName, joinRemotePath } from "@/lib/remoteFiles";
import type { FileEntry } from "@/types/server";
import { nameProblem, plural, withoutArchiveEnding } from "../format";
import { numbered } from "../localNames";
import { FormDialog, Path } from "./FormDialog";

const FORMATS = [".zip", ".tar.gz", ".tar", ".gz"] as const;
type Format = (typeof FORMATS)[number];

/** As wide as a field */
const WIDE = "flex w-full bg-well shadow-none [&>button]:flex-1 [&>button]:justify-center";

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
  const problem = nameProblem(clean) ?? (clean && taken.has(file) ? `${file} already exists` : null);
  return (
    <FormDialog
      lead={Package}
      title={one ? `Compress ${one.name}` : `Compress ${plural(entries.length, "item")}`}
      description={<>The archive goes to <Path>{folder}</Path>.</>}
      submitLabel="Compress"
      invalid={!clean || !!problem}
      onSubmit={() => onCompress(joinRemotePath(folder, file))}
      onClose={onClose}
    >
      {(tried) => (
        <>
          <Field label="Name" error={problem ?? (tried && !clean && "Enter a name")} hint={clean ? file : undefined}>
            {(c) => (
              <Input
                {...c}
                data-autofocus="all"
                autoComplete="off"
                spellCheck={false}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            )}
          </Field>
          <Field label="Format">
            {() => (
              <Segmented
                label="Format"
                value={format}
                onChange={setFormat}
                options={formats.map((value) => ({ value, label: value.slice(1) }))}
                className={WIDE}
              />
            )}
          </Field>
        </>
      )}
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
  const problem = nameProblem(clean);
  return (
    <FormDialog
      lead={PackageOpen}
      title={`Extract ${entry.name}`}
      description="Badami asks before it replaces a file."
      submitLabel="Extract"
      invalid={where === "new" && (!clean || !!problem)}
      onSubmit={() => onExtract(where === "here" ? folder : joinRemotePath(folder, clean))}
      onClose={onClose}
    >
      {(tried) => (
        <div>
          <Field label="Extract to" hint={where === "here" ? <Path>{folder}</Path> : undefined}>
            {() => (
              <Segmented
                label="Extract to"
                value={where}
                onChange={setWhere}
                options={[
                  { value: "new", label: "A new folder" },
                  { value: "here", label: "This folder" },
                ]}
                className={WIDE}
              />
            )}
          </Field>
          <Collapse open={where === "new"}>
            <Field
              label="Name of the folder"
              className="pt-3.5"
              error={problem ?? (tried && !clean && "Enter a name")}
              hint={<Path>{joinRemotePath(folder, clean)}</Path>}
            >
              {(c) => (
                <Input
                  {...c}
                  data-autofocus="all"
                  autoComplete="off"
                  spellCheck={false}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              )}
            </Field>
          </Collapse>
        </div>
      )}
    </FormDialog>
  );
}
