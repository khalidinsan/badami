import { useEffect, useRef, useState, type ReactNode } from "react";
import { Eye, Key, Plus, RefreshCw, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { v4 as uuidv4 } from "uuid";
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
import { ErrorState, LoadingState } from "@/components/ui/view-state";
import type { ColumnInfo, ForeignKeyInfo, IndexInfo } from "@/hooks/useDbSchema";
import { notifyTableChanged, useTableChanged } from "@/hooks/useTableData";
import { useTableStructure } from "@/hooks/useTableStructure";
import { executeDdl } from "@/lib/dbApi";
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
import { errorText } from "@/lib/errors";
import { cn } from "@/lib/utils";
import type { DbEngine } from "@/stores/dbStore";
import { ColumnMultiSelect } from "./ColumnMultiSelect";
import { DdlPreviewModal } from "./DdlPreviewModal";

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
  const newColumns = usePending<ColumnDef>();
  const newIndexes = usePending<IndexDef>();
  const newFks = usePending<ForeignKeyDef>();
  const [plan, setPlan] = useState<Plan | null>(null);
  const [running, setRunning] = useState(false);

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
    setRunning(true);
    try {
      const result = await executeDdl({
        poolId,
        database: schema,
        statements: plan.steps.map((s) => s.sql),
      });
      const applied = plan.steps.slice(0, result.executed).flatMap((s) => s.pendingId ?? []);
      newColumns.remove(applied);
      newIndexes.remove(applied);
      newFks.remove(applied);
      // Also reloads this view
      if (result.executed > 0) notifyTableChanged({ poolId, database: schema, table: tableName });
      if (result.error === null) {
        toast.success(`Structure of ${tableName} updated`);
        setPlan(null);
      } else {
        setPlan({ ...plan, steps: plan.steps.slice(result.executed), error: result.error });
      }
    } catch (err) {
      setPlan({ ...plan, error: errorText(err) });
    } finally {
      setRunning(false);
    }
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
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex items-center justify-between border-b border-border px-3 py-2">
        <span className="text-sm font-medium">
          Structure: <span className="text-primary">{tableName}</span>
          {database && <span className="ml-1.5 text-xs text-muted-foreground">({database})</span>}
        </span>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            onClick={() => void reload()}
            disabled={loading}
            aria-label="Reload structure"
            title="Reload structure"
          >
            <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
          </Button>
          <Button
            variant={pendingCount > 0 ? "default" : "ghost"}
            size="sm"
            className="h-7 gap-1 text-xs"
            onClick={reviewPending}
            disabled={pendingCount === 0}
          >
            <Eye className="h-3.5 w-3.5" />
            Review changes{pendingCount > 0 && ` (${pendingCount})`}
          </Button>
        </div>
      </div>

      <div role="tablist" className="flex border-b border-border px-2">
        {tabs.map((tab) => (
          <button
            key={tab.key}
            role="tab"
            aria-selected={activeTab === tab.key}
            onClick={() => setActiveTab(tab.key)}
            className={cn(
              "border-b-2 px-3 py-1.5 text-xs transition-colors",
              activeTab === tab.key
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {tab.label}
            {tab.count !== undefined && (
              <span className="text-muted-foreground"> ({tab.count})</span>
            )}
            {tab.added > 0 && <span className="text-green-500"> +{tab.added}</span>}
          </button>
        ))}
      </div>

      {structure && error && (
        <div
          role="alert"
          className="flex items-center gap-3 border-b border-border bg-destructive/10 px-3 py-2 text-xs"
        >
          <p className="min-w-0 flex-1 break-words text-muted-foreground">
            <span className="font-medium text-destructive">
              Couldn't reload the structure. This may be out of date.
            </span>{" "}
            {error}
          </p>
          <Button
            size="sm"
            variant="outline"
            className="h-6 text-xs"
            onClick={() => void reload()}
          >
            Retry
          </Button>
        </div>
      )}

      <div className="flex-1 overflow-auto">
        {!structure ? (
          error ? (
            <ErrorState
              title={`Couldn't load the structure of ${tableName}`}
              error={error}
              onRetry={() => void reload()}
            />
          ) : (
            <LoadingState label="Loading structure..." />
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
    <table className="w-full border-collapse text-xs">
      <thead>
        <tr className="border-b-2 border-b-black/10 bg-muted/60 dark:border-b-white/15">
          {headers.map((label) => (
            <th
              key={label}
              className="px-2 py-1.5 text-left text-[10px] font-semibold uppercase tracking-wider text-muted-foreground"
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
      aria-label={label}
      title={label}
      className="rounded p-0.5 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
      onClick={onClick}
    >
      <Icon className="h-3 w-3" />
    </button>
  );
}

function AddButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <div className="p-2">
      <Button variant="ghost" size="sm" className="h-7 gap-1 text-xs" onClick={onClick}>
        <Plus className="h-3 w-3" />
        {label}
      </Button>
    </div>
  );
}

function EmptyRow({ span, children }: { span: number; children: ReactNode }) {
  return (
    <tr>
      <td colSpan={span} className="px-3 py-6 text-center text-muted-foreground">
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
      <SelectTrigger aria-label={label} className={cn("h-6 text-xs", className)}>
        <SelectValue placeholder={`${label}...`} />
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
            <tr key={col.name} className="border-b border-border hover:bg-muted/40">
              <td className="px-2 py-1 text-muted-foreground">{i + 1}</td>
              <td className="px-2 py-1 font-medium">
                {col.is_primary_key && <Key className="mr-1 inline h-3 w-3 text-yellow-500" />}
                {col.name}
              </td>
              <td className="px-2 py-1">
                <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                  {base}
                </span>
              </td>
              <td className="px-2 py-1 text-muted-foreground">{argument || "—"}</td>
              <td className="px-2 py-1">
                {col.is_primary_key && <span className="font-medium text-yellow-500">PK</span>}
              </td>
              <td className="px-2 py-1">
                {col.is_nullable ? (
                  <span className="text-green-500">YES</span>
                ) : (
                  <span className="text-red-500">NO</span>
                )}
              </td>
              <td className="px-2 py-1 text-muted-foreground">
                {col.default_value ?? <span className="italic opacity-40">none</span>}
              </td>
              <td className="px-2 py-1 text-muted-foreground">{col.extra ?? ""}</td>
              <td className="px-2 py-1">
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
            <tr key={col.id} className="border-b border-border bg-green-500/5">
              <td className="px-2 py-1 font-medium text-green-500">+</td>
              <td className="px-2 py-1">
                <Input
                  autoFocus
                  aria-label="Column name"
                  value={col.name}
                  onChange={(e) => pending.update(col.id, { name: e.target.value })}
                  placeholder="column_name"
                  className="h-6 text-xs"
                />
              </td>
              <td className="px-2 py-1">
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
              <td className="px-2 py-1">
                {base in TYPE_ARGUMENTS && engine !== "sqlite" ? (
                  <Input
                    aria-label="Length or values"
                    value={argument}
                    onChange={(e) =>
                      pending.update(col.id, {
                        dataType: e.target.value ? `${base}(${e.target.value})` : base,
                      })
                    }
                    placeholder={TYPE_ARGUMENTS[base]}
                    className="h-6 w-20 text-xs"
                  />
                ) : (
                  <span className="text-muted-foreground/40">—</span>
                )}
              </td>
              <td className="px-2 py-1">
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
              <td className="px-2 py-1">
                <Checkbox
                  aria-label="Allows NULL"
                  checked={col.nullable && !col.isPrimaryKey}
                  disabled={col.isPrimaryKey}
                  onCheckedChange={(checked) =>
                    pending.update(col.id, { nullable: checked === true })
                  }
                />
              </td>
              <td className="px-2 py-1">
                <Input
                  aria-label="Default value as SQL"
                  title="A SQL value, such as 0 or 'text'"
                  value={col.defaultValue ?? ""}
                  onChange={(e) =>
                    pending.update(col.id, { defaultValue: e.target.value || null })
                  }
                  placeholder="0 or 'text'"
                  className="h-6 text-xs"
                />
              </td>
              <td className="px-2 py-1">
                <Input
                  aria-label="Extra SQL"
                  value={col.extra ?? ""}
                  onChange={(e) => pending.update(col.id, { extra: e.target.value || null })}
                  placeholder="extra"
                  className="h-6 text-xs"
                />
              </td>
              <td className="px-2 py-1">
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
          <tr key={idx.name} className="border-b border-border hover:bg-muted/40">
            <td className="px-2 py-1 font-medium">{idx.name}</td>
            <td className="px-2 py-1">
              <span
                className={cn(
                  "rounded px-1.5 py-0.5 text-[10px] font-medium",
                  idx.index_type === "PRIMARY"
                    ? "bg-yellow-500/15 text-yellow-500"
                    : idx.index_type === "UNIQUE"
                      ? "bg-blue-500/15 text-blue-500"
                      : "bg-muted text-muted-foreground",
                )}
              >
                {idx.index_type}
              </span>
            </td>
            <td className="px-2 py-1 text-muted-foreground">{idx.columns.join(", ")}</td>
            <td className="px-2 py-1">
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
          <tr key={idx.id} className="border-b border-border bg-green-500/5">
            <td className="px-2 py-1">
              {idx.type !== "PRIMARY" && (
                <Input
                  aria-label="Index name"
                  value={idx.name}
                  onChange={(e) => pending.update(idx.id, { name: e.target.value })}
                  placeholder={defaultIndexName(tableName, idx.columns)}
                  className="h-6 text-xs"
                />
              )}
            </td>
            <td className="px-2 py-1">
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
            <td className="px-2 py-1">
              <ColumnMultiSelect
                columns={availableColumns}
                value={idx.columns}
                onChange={(columns) => pending.update(idx.id, { columns })}
                className="h-6 w-full"
              />
            </td>
            <td className="px-2 py-1">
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
          <tr key={i} className="border-b border-border hover:bg-muted/40">
            <td className="px-2 py-1 font-medium">{fk.name}</td>
            <td className="px-2 py-1">{fk.column}</td>
            <td className="px-2 py-1 text-muted-foreground">
              {fk.ref_table}.{fk.ref_column}
            </td>
            <td className="px-2 py-1 text-muted-foreground">{fk.on_delete ?? "—"}</td>
            <td className="px-2 py-1 text-muted-foreground">{fk.on_update ?? "—"}</td>
            <td className="px-2 py-1">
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
          <tr key={fk.id} className="border-b border-border bg-green-500/5">
            <td className="px-2 py-1">
              <Input
                aria-label="Foreign key name"
                value={fk.name}
                onChange={(e) => pending.update(fk.id, { name: e.target.value })}
                placeholder={defaultForeignKeyName(tableName, fk.column || "column")}
                className="h-6 text-xs"
              />
            </td>
            <td className="px-2 py-1">
              <OptionSelect
                label="Column"
                value={fk.column}
                options={availableColumns}
                onChange={(column) => pending.update(fk.id, { column })}
              />
            </td>
            <td className="px-2 py-1">
              <div className="flex gap-1">
                <Input
                  aria-label="Referenced table"
                  value={fk.refTable}
                  onChange={(e) => pending.update(fk.id, { refTable: e.target.value })}
                  placeholder="table"
                  className="h-6 flex-1 text-xs"
                />
                <Input
                  aria-label="Referenced column"
                  value={fk.refColumn}
                  onChange={(e) => pending.update(fk.id, { refColumn: e.target.value })}
                  placeholder="column"
                  className="h-6 flex-1 text-xs"
                />
              </div>
            </td>
            <td className="px-2 py-1">
              <OptionSelect
                label="On delete"
                value={fk.onDelete}
                options={FK_ACTIONS}
                onChange={(onDelete) => pending.update(fk.id, { onDelete })}
              />
            </td>
            <td className="px-2 py-1">
              <OptionSelect
                label="On update"
                value={fk.onUpdate}
                options={FK_ACTIONS}
                onChange={(onUpdate) => pending.update(fk.id, { onUpdate })}
              />
            </td>
            <td className="px-2 py-1">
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
        <p className="p-3 text-xs text-muted-foreground">
          SQLite sets foreign keys only when a table is created.
        </p>
      )}
    </div>
  );
}
