import { useState } from "react";
import { ShieldCheck } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import type { FileEntry, FileTask } from "@/types/server";
import { plural } from "../format";
import { fromOctal, hasRight, RIGHTS, toggleRight, toOctal, WHO } from "../permissions";
import { whyProtected } from "../protectedPaths";
import { FormDialog, Path } from "./FormDialog";

const LABELS = { owner: "Owner", group: "Group", public: "Everyone", read: "Read", write: "Write", execute: "Execute" };
/** A user or group name, or its number */
const ACCOUNT = /^[A-Za-z0-9_][A-Za-z0-9_.@-]*\$?$/;

/** The value all entries share, or null */
function shared<T>(entries: FileEntry[], read: (entry: FileEntry) => T): T | null {
  const first = read(entries[0]);
  return entries.every((entry) => read(entry) === first) ? first : null;
}

export function PermissionsDialog({
  entries,
  home,
  onApply,
  onClose,
}: {
  entries: FileEntry[];
  home: string | null;
  onApply: (task: FileTask & { kind: "permissions" }) => void;
  onClose: () => void;
}) {
  const before = {
    mode: shared(entries, (e) => e.mode),
    owner: shared(entries, (e) => e.owner) ?? "",
    group: shared(entries, (e) => e.group) ?? "",
  };
  const [octal, setOctal] = useState(before.mode === null ? "" : toOctal(before.mode));
  const [owner, setOwner] = useState(before.owner);
  const [group, setGroup] = useState(before.group);
  const [recursive, setRecursive] = useState(false);

  const mode = fromOctal(octal);
  const folders = entries.filter((e) => e.kind === "directory");
  const newOwner = owner.trim() !== before.owner ? owner.trim() : undefined;
  const newGroup = group.trim() !== before.group ? group.trim() : undefined;
  // With subfolders, the same mode still changes what is in them.
  const newMode = mode !== null && (recursive || mode !== before.mode) ? mode : undefined;
  const accountError = (name: string | undefined) => !!name && !ACCOUNT.test(name) && "Use a name or number";
  const badMode = octal !== "" && mode === null;
  const refused = recursive
    ? folders.map((e) => whyProtected(e.path, home)).find((reason) => reason !== null)
    : null;
  const nothing = newMode === undefined && !newOwner && !newGroup;
  const one = entries.length === 1 ? entries[0] : null;

  return (
    <FormDialog
      lead={ShieldCheck}
      title={one ? `Permissions of ${one.name}` : `Permissions of ${plural(entries.length, "item")}`}
      description={one ? <Path>{one.path}</Path> : entries.slice(0, 6).map((e) => e.name).join(", ")}
      submitLabel="Apply"
      invalid={nothing || !!accountError(newOwner) || !!accountError(newGroup) || !!refused || badMode}
      note={nothing && !badMode && "Nothing changed yet"}
      warning={
        refused && (
          <Notice title={refused}>Changing everything in it could lock you out.</Notice>
        )
      }
      onSubmit={() =>
        onApply({
          kind: "permissions",
          paths: entries.map((e) => e.path),
          ...(newMode !== undefined && { mode: newMode }),
          ...(newOwner && { owner: newOwner }),
          ...(newGroup && { group: newGroup }),
          recursive,
        })
      }
      onClose={onClose}
    >
      <div className="rounded-2xl bg-well px-4 py-2">
        <table className="w-full text-[13px]">
        <thead>
          <tr className="text-[11px] text-muted-foreground">
            <th />
            {RIGHTS.map((right) => (
              <th key={right} scope="col" className="pb-1.5 font-semibold">
                {LABELS[right]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {WHO.map((who) => (
            <tr key={who} className="not-first:border-t not-first:border-border">
              <th scope="row" className="py-2.5 text-left font-medium">
                {LABELS[who]}
              </th>
              {RIGHTS.map((right) => (
                <td key={right} className="text-center">
                  <Checkbox
                    className="mx-auto"
                    checked={mode !== null && hasRight(mode, who, right)}
                    onCheckedChange={() => setOctal(toOctal(toggleRight(mode ?? 0, who, right)))}
                    aria-label={`${LABELS[who]}: ${LABELS[right].toLowerCase()}`}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        </table>
      </div>
      <div className="grid grid-cols-3 gap-3">
        <Field label="Number" error={badMode && "Such as 755"} hint={before.mode === null ? "They differ" : undefined}>
          {(c) => (
            <Input
              {...c}
              data-autofocus=""
              inputMode="numeric"
              maxLength={4}
              className="font-mono"
              value={octal}
              placeholder="755"
              onChange={(e) => setOctal(e.target.value.trim())}
            />
          )}
        </Field>
        <Field label="Owner" error={accountError(newOwner)}>
          {(c) => (
            <Input
              {...c}
              autoComplete="off"
              spellCheck={false}
              value={owner}
              placeholder={before.owner || "www-data"}
              onChange={(e) => setOwner(e.target.value)}
            />
          )}
        </Field>
        <Field label="Group" error={accountError(newGroup)}>
          {(c) => (
            <Input
              {...c}
              autoComplete="off"
              spellCheck={false}
              value={group}
              placeholder={before.group || "www-data"}
              onChange={(e) => setGroup(e.target.value)}
            />
          )}
        </Field>
      </div>
      {folders.length > 0 && (
        <label className="flex items-start gap-2.5 text-[13px]">
          <Checkbox className="mt-0.5" checked={recursive} onCheckedChange={(on) => setRecursive(on === true)} />
          <span>
            Include everything in {folders.length === 1 ? "the folder" : "the folders"}
            {recursive && newMode !== undefined && (
              <span className="block text-xs text-warning-ink">
                {(newMode & 0o111) !== 0
                  ? "All files in it become executable too."
                  : "Folders can also be opened by everyone who can read them."}
              </span>
            )}
          </span>
        </label>
      )}
    </FormDialog>
  );
}
