import { SelectItem } from "@/components/ui/select";

/** "8.4" on a soft square */
export function VersionPlate({ version }: { version: string }) {
  return (
    <span
      aria-hidden
      className="grid size-7 shrink-0 place-items-center rounded-lg bg-blue-soft text-[11px] font-semibold text-blue-ink tabular-nums"
    >
      {version}
    </span>
  );
}

/** The PHP versions of a list. `installed` is null while that isn't known. */
export function PhpVersionItems({ versions, installed }: { versions: string[]; installed: string[] | null }) {
  return versions.map((version) => (
    <SelectItem
      key={version}
      value={version}
      icon={<VersionPlate version={version} />}
      sub={installed && !installed.includes(version) ? "Not installed" : undefined}
    >
      PHP {version}
    </SelectItem>
  ));
}
