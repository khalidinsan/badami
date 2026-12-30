import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { motion } from "framer-motion";
import { Key, Plus, RefreshCw, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { v4 as uuidv4 } from "uuid";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ErrorState } from "@/components/ui/view-state";
import type { ColumnInfo, ForeignKeyInfo, IndexInfo } from "@/hooks/useDbSchema";
import { notifyTableChanged, useTableChanged } from "@/hooks/useTableData";
import { useTableStructure } from "@/hooks/useTableStructure";
import { confirmAction } from "@/lib/confirm";
import {
  defaultForeignKeyName,
  defaultIndexName,
  generateAddColumn,
  generateAddForeignKey,
  generateAddIndex,
  generateDropColumn,
  generateDropForeignKey,
  generateDropIndex,
  isMysql,
  type ColumnDef,
  type ForeignKeyDef,
  type IndexDef,
} from "@/lib/ddlGenerator";
import { cn } from "@/lib/utils";
import type { DbEngine } from "@/stores/dbStore";
import { AlertStrip } from "../table/AlertStrip";
import { GridSkeleton } from "../table/GridSkeleton";
import { PendingBar } from "../table/PendingBar";
import { ColumnMultiSelect } from "./ColumnMultiSelect";
import { DdlPreviewModal } from "./DdlPreviewModal";
import { useDdlRun } from "./useDdlRun";

interface TableStructureEditorProps {
  poolId: string;
  tableName: string;
  engine: DbEngine;
  database?: string;
  /** False while another tab of the database page is shown. The editor stays mounted. */
  isActive: boolean;
  onDirtyChange: (dirty: boolean) => void;
}

type TabType = "columns" | "indexes" | "foreign_keys";
type Pending<T> = T & { id: string };

/** Statements waiting for the user's go-ahead */
interface Plan {
  steps: { sql: string; /** The pending addition it applies */ pendingId?: string }[];
  destructiveLabel?: string;
  error: string | null;
}

/** Additions that are not in the database yet */
interface PendingList<T> {
  items: Pending<T>[];
  add: (item: T) => void;
  update: (id: string, patch: Partial<T>) => void;
  remove: (ids: string[]) => void;
}

function usePending<T extends object>(): PendingList<T> {
  const [items, setItems] = useState<Pending<T>[]>([]);
  return {
    items,
    add: (item: T) => setItems((all) => [...all, { ...item, id: uuidv4() }]),
    update: (id: string, patch: Partial<T>) =>
      setItems((all) => all.map((item) => (item.id === id ? { ...item, ...patch } : item))),
    remove: (ids: string[]) => setItems((all) => all.filter((item) => !ids.includes(item.id))),
  };
}

export function TableStructureEditor({
  poolId,
  tableName,
  engine,
  database,
  isActive,
  onDirtyChange,
}: TableStructureEditorProps) {
  const schema = database ?? null;
  const { structure, loading, error, reload } = useTableStructure(poolId, schema, tableName);
  useTableChanged(poolId, schema, tableName, () => void reload());

  const [activeTab, setActiveTab] = useState<TabType>("columns");
  const tabMarker = useId();
  const newColumns = usePending<ColumnDef>();
  const newIndexes = usePending<IndexDef>();
  const newFks = usePending<ForeignKeyDef>();
  const [plan, setPlan] = useState<Plan | null>(null);
  const { running, run } = useDdlRun(poolId, schema);

  const availableColumns = [
    ...(structure?.columns ?? []).map((c) => c.name),
    ...newColumns.items.map((c) => c.name.trim()).filter(Boolean),
  ];
  // Renaming or removing a new column takes it out of the new indexes
  const indexesToAdd = newIndexes.items.map((idx) => ({
    ...idx,
    columns: idx.columns.filter((c) => availableColumns.includes(c)),
  }));

  const pendingCount = newColumns.items.length + newIndexes.items.length + newFks.items.length;
  const reportDirty = useRef(onDirtyChange);
  reportDirty.current = onDirtyChange;
  useEffect(() => reportDirty.current(pendingCount > 0), [pendingCount]);

  const reviewDrop = (destructiveLabel: string, sql: string) =>
    setPlan({ steps: [{ sql }], destructiveLabel, error: null });

  const reviewPending = () => {
    const incomplete: [TabType, string] | null = newColumns.items.some((c) => !c.name.trim())
      ? ["columns", "Name every new column, or remove it"]
      : indexesToAdd.some((i) => i.columns.length === 0)
        ? ["indexes", "Choose the columns of every new index, or remove it"]
        : newFks.items.some((f) => !f.column || !f.refTable.trim() || !f.refColumn.trim())
          ? ["foreign_keys", "Fill in every new foreign key, or remove it"]
          : null;
    if (incomplete) {
      setActiveTab(incomplete[0]);
      toast.error(incomplete[1]);
      return;
    }
    // Columns come first, because the others can use them
    setPlan({
      steps: [
        ...newColumns.items.map((c) => ({
          sql: generateAddColumn(tableName, c, engine),
          pendingId: c.id,
        })),
        ...indexesToAdd.map((i) => ({
          sql: generateAddIndex(tableName, i, engine),
          pendingId: i.id,
        })),
        ...newFks.items.map((f) => ({
          sql: generateAddForeignKey(tableName, f, engine),
          pendingId: f.id,
        })),
      ],
      error: null,
    });
  };

  const execute = async () => {
    if (!plan) return;
    const result = await run(
      plan.steps.map((s) => s.sql),
      {
        running: `Changing the structure of ${tableName}`,
        done: `Structure of ${tableName} updated`,
        failed: `Couldn't change ${tableName}`,
      },
    );
    const applied = plan.steps.slice(0, result.executed).flatMap((s) => s.pendingId ?? []);
    newColumns.remove(applied);
    newIndexes.remove(applied);
    newFks.remove(applied);
    // Also reloads this view
    if (result.executed > 0) notifyTableChanged({ poolId, database: schema, table: tableName });
    setPlan(
      result.error === null
        ? null
        : { ...plan, steps: plan.steps.slice(result.executed), error: result.error },
    );
  };

  const undoAll = async () => {
    if (
      !(await confirmAction({
        title: "Discard your changes?",
        description: `The additions to ${tableName} that you haven't saved will be lost.`,
        confirmLabel: "Discard changes",
        destructive: true,
      }))
    ) {
      return;
    }
    for (const list of [newColumns, newIndexes, newFks]) list.remove(list.items.map((i) => i.id));
  };

  const tabs: { key: TabType; label: string; count?: number; added: number }[] = [
    {
      key: "columns",
      label: "Columns",
      count: structure?.columns.length,
      added: newColumns.items.length,
    },
    {
      key: "indexes",
      label: "Indexes",
      count: structure?.indexes.length,
      added: newIndexes.items.length,
    },
    {
      key: "foreign_keys",
      label: "Foreign keys",
      count: structure?.foreign_keys.length,
      added: newFks.items.length,
    },
  ];

  const hasPrimaryKey =
    !!structure?.columns.some((c) => c.is_primary_key) ||
    newColumns.items.some((c) => c.isPrimaryKey);

  return (
    <div className="surface-card relative flex h-full flex-col overflow-hidden">
      <div className="flex shrink-0 flex-wrap items-center gap-2 px-5 pt-4 pb-2">
        <h2 className="min-w-0 truncate font-display text-[17px] font-semibold">
          Structure: {tableName}
        </h2>
        {database && <span className="text-xs text-muted-foreground">{database}</span>}
        <Button
          variant="ghost"
          size="icon-sm"
          className="ml-auto"
          onClick={() => void reload()}
          disabled={loading}
          aria-label="Reload structure"
          title="Reload structure"
        >
          <RefreshCw className={cn(loading && "animate-spin")} />
        </Button>
      </div>

      <div role="tablist" className="flex shrink-0 gap-1 overflow-x-auto border-b border-border px-4 pb-3 [scrollbar-width:none]">
        {tabs.map((tab) => (
          <button
            key={tab.key}
            role="tab"
            aria-selected={activeTab === tab.key}
            onClick={() => setActiveTab(tab.key)}
            className={cn(
              "relative h-8 shrink-0 rounded-full px-3.5 text-[13px] whitespace-nowrap transition-colors",
              activeTab === tab.key
                ? "font-semibold text-blue-ink"
                : "font-medium text-ink-2 hover:text-foreground",
            )}
          >
            {activeTab === tab.key && (
              <motion.span
                layoutId={tabMarker}
                className="absolute inset-0 rounded-full bg-blue-soft"
                transition={{ type: "spring", stiffness: 420, damping: 34 }}
              />
            )}
            <span className="relative">
              {tab.label}
              {tab.count !== undefined && (
                <span className="font-normal text-muted-foreground tabular-nums"> {tab.count}</span>
              )}
              {tab.added > 0 && <span className="text-almond-ink"> +{tab.added} new</span>}
            </span>
          </button>
        ))}
      </div>

      {structure && error && (
        <div className="shrink-0 pt-3">
          <AlertStrip
            title="Couldn't reload the structure. This may be out of date."
            message={error}
          >
            <Button size="sm" variant="outline" onClick={() => void reload()}>
              Retry
            </Button>
          </AlertStrip>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-auto px-2 pb-28">
        {!structure ? (
          error ? (
            <ErrorState
              title={`Couldn't load the structure of ${tableName}`}
              error={error}
              onRetry={() => void reload()}
            />
          ) : (
            <GridSkeleton label={`Loading the structure of ${tableName}`} />
          )
        ) : activeTab === "columns" ? (
          <ColumnsPanel
            columns={structure.columns}
            pending={newColumns}
            engine={engine}
            canAddPrimaryKey={
              engine !== "sqlite" && !structure.columns.some((c) => c.is_primary_key)
            }
            onDrop={(name) =>
              reviewDrop(`Drop column ${name}`, generateDropColumn(tableName, name, engine))
            }
          />
        ) : activeTab === "indexes" ? (
          <IndexesPanel
            tableName={tableName}
            indexes={structure.indexes}
            pending={{ ...newIndexes, items: indexesToAdd }}
            availableColumns={availableColumns}
            canAddPrimaryKey={engine !== "sqlite" && !hasPrimaryKey}
            onDrop={(name) =>
              reviewDrop(`Drop index ${name}`, generateDropIndex(tableName, name, engine))
            }
          />
        ) : (
          <ForeignKeysPanel
            tableName={tableName}
            foreignKeys={structure.foreign_keys}
            pending={newFks}
            availableColumns={availableColumns}
            editable={engine !== "sqlite"}
            onDrop={(name) =>
              reviewDrop(
                `Drop foreign key ${name}`,
                generateDropForeignKey(tableName, name, engine),
              )
            }
          />
        )}
      </div>

      <PendingBar
        state={pendingCount > 0 && !plan ? "pending" : null}
        label={`${pendingCount} addition${pendingCount === 1 ? "" : "s"}, not saved yet`}
        onReview={reviewPending}
        onUndoAll={() => void undoAll()}
      />
      {plan && isActive && (
        <DdlPreviewModal
          statements={plan.steps.map((s) => s.sql)}
          destructiveLabel={plan.destructiveLabel}
          target={database ? `${database}.${tableName}` : tableName}
          running={running}
          error={plan.error}
          onExecute={() => void execute()}
          onClose={() => setPlan(null)}
        />
      )}
    </div>
  );
}

// ── Data types ──────────────────────────────────────────────────────

const MYSQL_TYPES = [
  "INT", "BIGINT", "SMALLINT", "TINYINT", "MEDIUMINT",
  "FLOAT", "DOUBLE", "DECIMAL",
  "VARCHAR", "CHAR", "TEXT", "MEDIUMTEXT", "LONGTEXT", "TINYTEXT",
  "DATE", "DATETIME", "TIMESTAMP", "TIME", "YEAR",
  "BOOLEAN", "BOOL",
  "JSON", "BLOB", "MEDIUMBLOB", "LONGBLOB", "BINARY", "VARBINARY",
  "ENUM", "SET",
];

const PG_TYPES = [
  "INTEGER", "BIGINT", "SMALLINT", "SERIAL", "BIGSERIAL",
  "FLOAT", "DOUBLE PRECISION", "DECIMAL", "NUMERIC", "REAL",
  "VARCHAR", "CHAR", "TEXT",
  "DATE", "TIMESTAMP", "TIMESTAMPTZ", "TIME", "TIMETZ", "INTERVAL",
  "BOOLEAN",
  "JSON", "JSONB", "UUID", "BYTEA",
];

const SQLITE_TYPES = ["INTEGER", "TEXT", "REAL", "BLOB", "NUMERIC"];

/** Types with an argument, and the one to start with */
const TYPE_ARGUMENTS: Record<string, string> = {
  VARCHAR: "255",
  CHAR: "1",
  VARBINARY: "255",
  BINARY: "16",
  DECIMAL: "10,2",
  NUMERIC: "10,2",
  ENUM: "'a','b'",
  SET: "'a','b'",
};

/** "varchar(255)" → { base: "VARCHAR", argument: "255" } */
function splitDataType(raw: string): { base: string; argument: string } {
  const m = raw.trim().match(/^([A-Z _]+?)(?:\((.*)\))?$/i);
  if (!m) return { base: raw.toUpperCase(), argument: "" };
  return { base: m[1].trim().toUpperCase(), argument: m[2] ?? "" };
}

// ── Shared parts ────────────────────────────────────────────────────

function PanelTable({ headers, children }: { headers: string[]; children: ReactNode }) {
  return (
    <table className="w-full border-collapse text-[13px]">
      <thead>
        <tr className="border-b border-border">
          {headers.map((label) => (
            <th
              key={label}
              className="px-3 py-2 text-left text-xs font-medium whitespace-nowrap text-ink-2"
            >
              {label}
            </th>
          ))}
          <th className="w-8" />
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  );
}

function RowButton({
  label,
  icon: Icon,
  onClick,
}: {
  label: string;
  icon: typeof Trash2;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className="grid size-7 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-danger-soft hover:text-danger-ink"
      onClick={onClick}
    >
      <Icon className="size-3.5" />
    </button>
  );
}

function AddButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <div className="p-2">
      <Button variant="ghost" size="sm" className="text-blue-ink" onClick={onClick}>
        <Plus />
        {label}
      </Button>
    </div>
  );
}

function EmptyRow({ span, children }: { span: number; children: ReactNode }) {
  return (
    <tr>
      <td colSpan={span} className="px-3 py-8 text-center text-muted-foreground">
        {children}
      </td>
    </tr>
  );
}

function OptionSelect({
  label,
  value,
  options,
  onChange,
  className,
}: {
  label: string;
  value: string;
  options: string[];
  onChange: (value: string) => void;
  className?: string;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger size="sm" aria-label={label} className={cn("text-[13px]", className)}>
        <SelectValue placeholder={label} />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option} value={option}>
            {option}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

// ── Columns ─────────────────────────────────────────────────────────

function ColumnsPanel({
  columns,
  pending,
  engine,
  canAddPrimaryKey,
  onDrop,
}: {
  columns: ColumnInfo[];
  pending: PendingList<ColumnDef>;
  engine: DbEngine;
  canAddPrimaryKey: boolean;
  onDrop: (name: string) => void;
}) {
  const types = isMysql(engine) ? MYSQL_TYPES : engine === "sqlite" ? SQLITE_TYPES : PG_TYPES;

  return (
    <div className="overflow-x-auto">
      <PanelTable headers={["#", "Name", "Type", "Length", "PK", "Null", "Default", "Extra"]}>
        {columns.map((col, i) => {
          const { base, argument } = splitDataType(col.data_type);
          return (
            <tr key={col.name} className="border-b border-border hover:bg-well">
              <td className="px-3 py-1.5 text-muted-foreground">{i + 1}</td>
              <td className="px-3 py-1.5 font-medium">
                {col.is_primary_key && <Key className="mr-1.5 inline size-3.5 text-almond-ink" />}
                {col.name}
              </td>
              <td className="px-3 py-1.5">
                <Badge variant="secondary">{base}</Badge>
              </td>
              <td className="px-3 py-1.5 text-muted-foreground">{argument}</td>
              <td className="px-3 py-1.5">
                {col.is_primary_key && <Badge variant="almond">PK</Badge>}
              </td>
              <td className="px-3 py-1.5">
                <span className={col.is_nullable ? "text-muted-foreground" : "font-medium"}>
                  {col.is_nullable ? "Yes" : "No"}
                </span>
              </td>
              <td className="px-3 py-1.5 text-muted-foreground">
                {col.default_value ?? <span className="text-xs italic opacity-70">none</span>}
              </td>
              <td className="px-3 py-1.5 text-muted-foreground">{col.extra ?? ""}</td>
              <td className="px-3 py-1.5">
                <RowButton
                  label={`Drop column ${col.name}`}
                  icon={Trash2}
                  onClick={() => onDrop(col.name)}
                />
              </td>
            </tr>
          );
        })}

        {pending.items.map((col) => {
          const { base, argument } = splitDataType(col.dataType);
          return (
            <tr key={col.id} className="border-b border-border bg-almond-soft/50">
              <td className="px-3 py-1.5 font-semibold text-almond-ink">
                <Plus aria-label="New" className="size-3.5" />
              </td>
              <td className="px-3 py-1.5">
                <Input
                  autoFocus
                  aria-label="Column name"
                  value={col.name}
                  onChange={(e) => pending.update(col.id, { name: e.target.value })}
                  placeholder="column_name"
                  className="h-8 min-w-28 text-[13px] md:text-[13px]"
                />
              </td>
              <td className="px-3 py-1.5">
                <OptionSelect
                  label="Type"
                  value={base}
                  options={types}
                  className="min-w-[110px]"
                  onChange={(type) =>
                    pending.update(col.id, {
                      dataType:
                        type in TYPE_ARGUMENTS && engine !== "sqlite"
                          ? `${type}(${TYPE_ARGUMENTS[type]})`
                          : type,
                    })
                  }
                />
              </td>
              <td className="px-3 py-1.5">
                {base in TYPE_ARGUMENTS && engine !== "sqlite" && (
                  <Input
                    aria-label="Length or values"
                    value={argument}
                    onChange={(e) =>
                      pending.update(col.id, {
                        dataType: e.target.value ? `${base}(${e.target.value})` : base,
                      })
                    }
                    placeholder={TYPE_ARGUMENTS[base]}
                    className="h-8 w-24 text-[13px] md:text-[13px]"
                  />
                )}
              </td>
              <td className="px-3 py-1.5">
                {canAddPrimaryKey && (
                  <Checkbox
                    aria-label="Primary key"
                    checked={col.isPrimaryKey}
                    onCheckedChange={(checked) => {
                      // A table has one primary key, so this one replaces any other
                      for (const other of pending.items) {
                        pending.update(other.id, {
                          isPrimaryKey: other.id === col.id && checked === true,
                        });
                      }
                    }}
                  />
                )}
              </td>
              <td className="px-3 py-1.5">
                <Checkbox
                  aria-label="Allows NULL"
                  checked={col.nullable && !col.isPrimaryKey}
                  disabled={col.isPrimaryKey}
                  onCheckedChange={(checked) =>
                    pending.update(col.id, { nullable: checked === true })
                  }
                />
              </td>
              <td className="px-3 py-1.5">
                <Input
                  aria-label="Default value as SQL"
                  title="A SQL value, such as 0 or 'text'"
                  value={col.defaultValue ?? ""}
                  onChange={(e) =>
                    pending.update(col.id, { defaultValue: e.target.value || null })
                  }
                  placeholder="0 or 'text'"
                  className="h-8 min-w-28 text-[13px] md:text-[13px]"
                />
              </td>
              <td className="px-3 py-1.5">
                <Input
                  aria-label="Extra SQL"
                  value={col.extra ?? ""}
                  onChange={(e) => pending.update(col.id, { extra: e.target.value || null })}
                  placeholder="extra"
                  className="h-8 min-w-28 text-[13px] md:text-[13px]"
                />
              </td>
              <td className="px-3 py-1.5">
                <RowButton
                  label="Remove new column"
                  icon={X}
                  onClick={() => pending.remove([col.id])}
                />
              </td>
            </tr>
          );
        })}
      </PanelTable>
      <AddButton
        label="Add column"
        onClick={() =>
          pending.add({
            name: "",
            dataType: engine === "sqlite" ? "TEXT" : "VARCHAR(255)",
            nullable: true,
            isPrimaryKey: false,
            defaultValue: null,
            extra: null,
          })
        }
      />
    </div>
  );
}

// ── Indexes ─────────────────────────────────────────────────────────

function IndexesPanel({
  tableName,
  indexes,
  pending,
  availableColumns,
  canAddPrimaryKey,
  onDrop,
}: {
  tableName: string;
  indexes: IndexInfo[];
  pending: PendingList<IndexDef>;
  availableColumns: string[];
  canAddPrimaryKey: boolean;
  onDrop: (name: string) => void;
}) {
  return (
    <div>
      <PanelTable headers={["Name", "Type", "Columns"]}>
        {indexes.length === 0 && pending.items.length === 0 && (
          <EmptyRow span={4}>This table has no indexes.</EmptyRow>
        )}
        {indexes.map((idx) => (
          <tr key={idx.name} className="border-b border-border hover:bg-well">
            <td className="px-3 py-1.5 font-medium">{idx.name}</td>
            <td className="px-3 py-1.5">
              <Badge
                variant={
                  idx.index_type === "PRIMARY"
                    ? "almond"
                    : idx.index_type === "UNIQUE"
                      ? "default"
                      : "secondary"
                }
              >
                {idx.index_type}
              </Badge>
            </td>
            <td className="px-3 py-1.5 text-muted-foreground">{idx.columns.join(", ")}</td>
            <td className="px-3 py-1.5">
              {idx.index_type !== "PRIMARY" && (
                <RowButton
                  label={`Drop index ${idx.name}`}
                  icon={Trash2}
                  onClick={() => onDrop(idx.name)}
                />
              )}
            </td>
          </tr>
        ))}

        {pending.items.map((idx) => (
          <tr key={idx.id} className="border-b border-border bg-almond-soft/50">
            <td className="px-3 py-1.5">
              {idx.type !== "PRIMARY" && (
                <Input
                  aria-label="Index name"
                  value={idx.name}
                  onChange={(e) => pending.update(idx.id, { name: e.target.value })}
                  placeholder={defaultIndexName(tableName, idx.columns)}
                  className="h-8 min-w-28 text-[13px] md:text-[13px]"
                />
              )}
            </td>
            <td className="px-3 py-1.5">
              <OptionSelect
                label="Index type"
                value={idx.type}
                options={[
                  "INDEX",
                  "UNIQUE",
                  ...(canAddPrimaryKey || idx.type === "PRIMARY" ? ["PRIMARY"] : []),
                ]}
                onChange={(type) => pending.update(idx.id, { type: type as IndexDef["type"] })}
              />
            </td>
            <td className="px-3 py-1.5">
              <ColumnMultiSelect
                columns={availableColumns}
                value={idx.columns}
                onChange={(columns) => pending.update(idx.id, { columns })}
                className="w-full"
              />
            </td>
            <td className="px-3 py-1.5">
              <RowButton
                label="Remove new index"
                icon={X}
                onClick={() => pending.remove([idx.id])}
              />
            </td>
          </tr>
        ))}
      </PanelTable>
      <AddButton
        label="Add index"
        onClick={() => pending.add({ name: "", type: "INDEX", columns: [] })}
      />
    </div>
  );
}

// ── Foreign keys ────────────────────────────────────────────────────

const FK_ACTIONS = ["NO ACTION", "RESTRICT", "CASCADE", "SET NULL"];

function ForeignKeysPanel({
  tableName,
  foreignKeys,
  pending,
  availableColumns,
  editable,
  onDrop,
}: {
  tableName: string;
  foreignKeys: ForeignKeyInfo[];
  pending: PendingList<ForeignKeyDef>;
  availableColumns: string[];
  /** SQLite can't add or drop foreign keys of an existing table */
  editable: boolean;
  onDrop: (name: string) => void;
}) {
  return (
    <div>
      <PanelTable headers={["Name", "Column", "References", "On delete", "On update"]}>
        {foreignKeys.length === 0 && pending.items.length === 0 && (
          <EmptyRow span={6}>This table has no foreign keys.</EmptyRow>
        )}
        {foreignKeys.map((fk, i) => (
          // A key over several columns has one row per column
          <tr key={i} className="border-b border-border hover:bg-well">
            <td className="px-3 py-1.5 font-medium">{fk.name}</td>
            <td className="px-3 py-1.5">{fk.column}</td>
            <td className="px-3 py-1.5 text-muted-foreground">
              {fk.ref_table}.{fk.ref_column}
            </td>
            <td className="px-3 py-1.5 text-muted-foreground">{fk.on_delete}</td>
            <td className="px-3 py-1.5 text-muted-foreground">{fk.on_update}</td>
            <td className="px-3 py-1.5">
              {editable && (
                <RowButton
                  label={`Drop foreign key ${fk.name}`}
                  icon={Trash2}
                  onClick={() => onDrop(fk.name)}
                />
              )}
            </td>
          </tr>
        ))}

        {pending.items.map((fk) => (
          <tr key={fk.id} className="border-b border-border bg-almond-soft/50">
            <td className="px-3 py-1.5">
              <Input
                aria-label="Foreign key name"
                value={fk.name}
                onChange={(e) => pending.update(fk.id, { name: e.target.value })}
                placeholder={defaultForeignKeyName(tableName, fk.column || "column")}
                className="h-8 min-w-28 text-[13px] md:text-[13px]"
              />
            </td>
            <td className="px-3 py-1.5">
              <OptionSelect
                label="Column"
                value={fk.column}
                options={availableColumns}
                onChange={(column) => pending.update(fk.id, { column })}
              />
            </td>
            <td className="px-3 py-1.5">
              <div className="flex gap-1">
                <Input
                  aria-label="Referenced table"
                  value={fk.refTable}
                  onChange={(e) => pending.update(fk.id, { refTable: e.target.value })}
                  placeholder="table"
                  className="h-8 min-w-24 flex-1 text-[13px] md:text-[13px]"
                />
                <Input
                  aria-label="Referenced column"
                  value={fk.refColumn}
                  onChange={(e) => pending.update(fk.id, { refColumn: e.target.value })}
                  placeholder="column"
                  className="h-8 min-w-24 flex-1 text-[13px] md:text-[13px]"
                />
              </div>
            </td>
            <td className="px-3 py-1.5">
              <OptionSelect
                label="On delete"
                value={fk.onDelete}
                options={FK_ACTIONS}
                onChange={(onDelete) => pending.update(fk.id, { onDelete })}
              />
            </td>
            <td className="px-3 py-1.5">
              <OptionSelect
                label="On update"
                value={fk.onUpdate}
                options={FK_ACTIONS}
                onChange={(onUpdate) => pending.update(fk.id, { onUpdate })}
              />
            </td>
            <td className="px-3 py-1.5">
              <RowButton
                label="Remove new foreign key"
                icon={X}
                onClick={() => pending.remove([fk.id])}
              />
            </td>
          </tr>
        ))}
      </PanelTable>
      {editable ? (
        <AddButton
          label="Add foreign key"
          onClick={() =>
            pending.add({
              name: "",
              column: "",
              refTable: "",
              refColumn: "",
              onDelete: "NO ACTION",
              onUpdate: "NO ACTION",
            })
          }
        />
      ) : (
        <p className="p-3 text-[13px] text-muted-foreground">
          SQLite sets foreign keys only when a table is created.
        </p>
      )}
    </div>
  );
}
