import { KeyRound, Link2Off, ListFilter, Lock, ShieldQuestionMark, Fingerprint, Table2, Waypoints } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { refreshTables, useTableList } from "@/hooks/useDbSchema";
import { useTableStructure } from "@/hooks/useTableStructure";
import type { ForeignKeyDef, IndexDef } from "@/lib/ddlGenerator";
import { cn } from "@/lib/utils";
import { ListField } from "./ListField";

export const INDEX_LABELS: Record<string, string> = { INDEX: "Index", UNIQUE: "Unique", PRIMARY: "Primary key" };

export function IndexTypeSelect({
  value,
  onChange,
  canBePrimary,
  className,
}: {
  value: IndexDef["type"];
  onChange: (value: IndexDef["type"]) => void;
  canBePrimary?: boolean;
  className?: string;
}) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as IndexDef["type"])}>
      <SelectTrigger size="sm" aria-label="Index type" className={cn("text-[13px]", className)}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="INDEX" icon={ListFilter} sub="Finds rows faster">
          Index
        </SelectItem>
        <SelectItem value="UNIQUE" icon={Fingerprint} sub="Also forbids doubles">
          Unique
        </SelectItem>
        {canBePrimary && (
          <SelectItem value="PRIMARY" icon={KeyRound} sub="Only while the table has none">
            Primary key
          </SelectItem>
        )}
      </SelectContent>
    </Select>
  );
}

const ACTIONS = [
  { value: "NO ACTION", label: "No action", sub: "Refuses while rows point here", icon: ShieldQuestionMark },
  { value: "RESTRICT", label: "Restrict", sub: "The same, checked at once", icon: Lock },
  { value: "CASCADE", label: "Cascade", sub: "Those rows go or change too", icon: Waypoints },
  { value: "SET NULL", label: "Set NULL", sub: "Those rows lose the link", icon: Link2Off },
];
export const actionLabel = (action: string | null) =>
  ACTIONS.find((a) => a.value === action?.toUpperCase())?.label ?? action;

export function KeyActionSelect({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger size="sm" aria-label={label} className="w-full min-w-28 text-[13px]">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {ACTIONS.map((action) => (
          <SelectItem key={action.value} value={action.value} icon={action.icon} sub={action.sub}>
            {action.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export const keyIsComplete = (fk: ForeignKeyDef) => !!(fk.column.trim() && fk.refTable.trim() && fk.refColumn.trim());

/** The column of this table that a foreign key belongs to */
export function OwnColumnField({
  value,
  onChange,
  columns,
  invalid,
}: {
  value: string;
  onChange: (column: string) => void;
  columns: { name: string; type?: string }[];
  invalid: boolean;
}) {
  return (
    <ListField
      label="Column"
      placeholder="Column"
      search="Find a column"
      value={value}
      onChange={onChange}
      groups={[{ items: columns.map((c) => ({ value: c.name, hint: c.type })) }]}
      control={{ "aria-invalid": invalid && !value ? true : undefined }}
    />
  );
}

/** Table and column that a foreign key points to. Typed names are taken when the lists don't load. */
export function ReferenceFields({
  poolId,
  database,
  fk,
  onChange,
  own,
  invalid,
}: {
  poolId: string;
  database: string | undefined;
  fk: ForeignKeyDef;
  onChange: (patch: Partial<ForeignKeyDef>) => void;
  /** This table, which may not exist yet */
  own: { name: string; columns: { name: string; type?: string }[] };
  invalid: boolean;
}) {
  const tables = useTableList(poolId, database);
  const isOwn = fk.refTable === own.name;
  const { structure, loading, error, reload } = useTableStructure(
    poolId,
    database ?? null,
    fk.refTable && !isOwn ? fk.refTable : null,
  );
  const names = (tables.items ?? []).filter((t) => t.table_type === "table").map((t) => t.name);
  if (own.name && !names.includes(own.name)) names.unshift(own.name);
  const columns = isOwn
    ? own.columns
    : (structure?.columns ?? []).map((c) => ({ name: c.name, type: c.data_type }));
  return (
    <>
      <ListField
        label="Referenced table"
        placeholder="Table"
        search="Find a table"
        value={fk.refTable}
        onChange={(refTable) => refTable !== fk.refTable && onChange({ refTable, refColumn: "" })}
        groups={[{ items: names.map((name) => ({ value: name, icon: Table2 })) }]}
        typed={!!tables.error}
        note={
          tables.error ? "Couldn't load the tables. You can type a name." : tables.loading && !tables.items ? "Loading tables" : undefined
        }
        onRetry={tables.error && database ? () => void refreshTables(poolId, database) : undefined}
        control={{ "aria-invalid": invalid && !fk.refTable ? true : undefined }}
      />
      <ListField
        label="Referenced column"
        placeholder="Column"
        search="Find a column"
        value={fk.refColumn}
        onChange={(refColumn) => onChange({ refColumn })}
        groups={[{ items: columns.map((c) => ({ value: c.name, hint: c.type })) }]}
        typed={!!error}
        note={
          !fk.refTable
            ? "Choose the table first"
            : error
              ? "Couldn't load the columns. You can type a name."
              : loading && !isOwn
                ? "Loading columns"
                : undefined
        }
        onRetry={error ? () => void reload() : undefined}
        control={{ "aria-invalid": invalid && !fk.refColumn ? true : undefined }}
      />
    </>
  );
}
