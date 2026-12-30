import { useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import type { FileEntry, FileTask } from "@/types/server";
import { plural } from "../format";
import { fromOctal, hasRight, RIGHTS, toggleRight, toOctal, WHO } from "../permissions";
import { whyProtected } from "../protectedPaths";
import { Field, FormDialog, Path } from "./FormDialog";

const LABELS = { owner: "Owner", group: "Group", public: "Public", read: "Read", write: "Write", execute: "Execute" };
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
  const badAccount = [newOwner, newGroup].some((name) => name && !ACCOUNT.test(name));
  const refused = recursive
    ? folders.map((e) => whyProtected(e.path, home)).find((reason) => reason !== null)
    : null;
  const nothing = newMode === undefined && !newOwner && !newGroup;
  const one = entries.length === 1 ? entries[0] : null;

  return (
    <FormDialog
      title={one ? `Permissions of ${one.name}` : `Permissions of ${plural(entries.length, "item")}`}
      description={one && <Path>{one.path}</Path>}
      submitLabel="Apply"
      disabled={nothing || badAccount || !!refused || (octal !== "" && mode === null)}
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
      className="sm:max-w-md"
    >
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
            <tr key={who} className="border-t border-border">
              <th scope="row" className="py-2.5 text-left font-medium">
                {LABELS[who]}
              </th>
              {RIGHTS.map((right) => (
                <td key={right} className="text-center">
                  <Checkbox
                    className="align-middle"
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
      <div className="grid grid-cols-3 gap-3">
        <Field
          label="Number"
          htmlFor="mode"
          problem={octal !== "" && mode === null ? "Such as 755" : null}
          hint={before.mode === null ? "They differ" : undefined}
        >
          <Input
            id="mode"
            autoFocus
            data-autofocus
            inputMode="numeric"
            maxLength={4}
            className="font-mono"
            value={octal}
            placeholder="755"
            onChange={(e) => setOctal(e.target.value.trim())}
          />
        </Field>
        <Field label="Owner" htmlFor="owner">
          <Input
            id="owner"
            autoComplete="off"
            spellCheck={false}
            value={owner}
            placeholder={before.owner || "www-data"}
            onChange={(e) => setOwner(e.target.value)}
          />
        </Field>
        <Field label="Group" htmlFor="group">
          <Input
            id="group"
            autoComplete="off"
            spellCheck={false}
            value={group}
            placeholder={before.group || "www-data"}
            onChange={(e) => setGroup(e.target.value)}
          />
        </Field>
      </div>
      {badAccount && (
        <p role="alert" className="text-xs text-danger-ink">
          Use the name of a user or group, or its number.
        </p>
      )}
      {folders.length > 0 && (
        <label className="flex items-start gap-2.5 text-[13px]">
          <Checkbox className="mt-0.5" checked={recursive} onCheckedChange={(on) => setRecursive(on === true)} />
          <span>
            Include everything in {folders.length === 1 ? "the folder" : "the folders"}
            {recursive && newMode !== undefined && (
              <span className="block text-xs text-muted-foreground">
                {(newMode & 0o111) !== 0
                  ? "All files in it become executable too."
                  : "Folders can also be opened by everyone who can read them."}
              </span>
            )}
          </span>
        </label>
      )}
      {refused && (
        <p role="alert" className="text-[13px] text-danger-ink">
          {refused} Changing everything in it could lock you out.
        </p>
      )}
    </FormDialog>
  );
}
