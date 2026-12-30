import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { motion } from "framer-motion";
import { Key, Link2, ListFilter, Plus, Trash2, Undo2, X } from "lucide-react";
import { v4 as uuidv4 } from "uuid";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { GLIDE, RefreshIcon, showFirstError } from "@/components/ui/motion";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import { Tip } from "@/components/ui/tooltip";
import { EmptyState } from "@/components/ui/view-state";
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
  type ColumnDef,
  type ForeignKeyDef,
  type IndexDef,
} from "@/lib/ddlGenerator";
import { cn } from "@/lib/utils";
import type { DbEngine } from "@/stores/dbStore";
import { removeWithUndo } from "../undoRemoval";
import { SqlBlock } from "../SqlBlock";
import { GridSkeleton } from "../table/GridSkeleton";
import { PendingBar } from "../table/PendingBar";
import { ColumnMultiSelect } from "./ColumnMultiSelect";
import {
  actionLabel,
  INDEX_LABELS,
  IndexTypeSelect,
  KeyActionSelect,
  keyIsComplete,
  OwnColumnField,
  ReferenceFields,
} from "./keyFields";
import { ListField } from "./ListField";
import { ReviewAdditionsDialog } from "./ReviewAdditionsDialog";
import { splitDataType, TYPE_ARGUMENTS, typeGroups, withArgument } from "./sqlTypes";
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
  steps: { sql: string; /** The addition it applies */ pendingId: string }[];
  error: string | null;
}

/** Additions that are not in the database yet */
interface PendingList<T> {
  items: Pending<T>[];
  add: (item: T) => void;
  update: (id: string, patch: Partial<T>) => void;
  remove: (ids: string[]) => void;
  /** Take one out, with Undo */
  discard: (id: string, title: string) => void;
}

function usePending<T extends object>(): PendingList<T> {
  const [items, setItems] = useState<Pending<T>[]>([]);
  return {
    items,
    add: (item: T) => setItems((all) => [...all, { ...item, id: uuidv4() }]),
    update: (id: string, patch: Partial<T>) =>
      setItems((all) => all.map((item) => (item.id === id ? { ...item, ...patch } : item))),
    remove: (ids: string[]) => setItems((all) => all.filter((item) => !ids.includes(item.id))),
    discard: (id: string, title: string) => {
      const item = items.find((other) => other.id === id);
      if (item) removeWithUndo(setItems, item, title);
    },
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
  /** Review was pressed too early, so what is missing is marked */
  const [checked, setChecked] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const { running, run } = useDdlRun(poolId, schema);

  const ownColumns = [
    ...(structure?.columns ?? []).map((c) => ({ name: c.name, type: c.data_type })),
    ...newColumns.items.filter((c) => c.name.trim()).map((c) => ({ name: c.name.trim(), type: c.dataType })),
  ];
  // Renaming or removing a new column takes it out of the new indexes
  const indexesToAdd = newIndexes.items.map((idx) => ({
    ...idx,
    columns: idx.columns.filter((c) => ownColumns.some((own) => own.name === c)),
  }));

  const pendingCount = newColumns.items.length + newIndexes.items.length + newFks.items.length;
  const reportDirty = useRef(onDirtyChange);
  reportDirty.current = onDirtyChange;
  useEffect(() => reportDirty.current(pendingCount > 0), [pendingCount]);

  const words = {
    running: `Changing the structure of ${tableName}`,
    done: `Structure of ${tableName} updated`,
    failed: `Couldn't change ${tableName}`,
  };
  const target = database ? `${database}.${tableName}` : tableName;

  const drop = (what: "column" | "index" | "foreign key", name: string, sql: string, loss: string) =>
    void confirmAction({
      title: `Drop ${what} “${name}”?`,
      description: `${loss} ${target}. This can't be undone.`,
      body: <SqlBlock>{sql}</SqlBlock>,
      icon: Trash2,
      confirmLabel: `Drop ${what}`,
      cancelLabel: "Keep it",
      destructive: true,
      run: async () => {
        const result = await run([sql], words);
        if (result.error !== null) throw new Error(result.error);
        notifyTableChanged({ poolId, database: schema, table: tableName });
      },
      runningLabel: "Dropping",
      failedTitle: `Couldn't drop the ${what}`,
    });

  const reviewPending = () => {
    const incomplete: TabType | null = newColumns.items.some((c) => !c.name.trim())
      ? "columns"
      : indexesToAdd.some((i) => i.columns.length === 0)
        ? "indexes"
        : !newFks.items.every(keyIsComplete)
          ? "foreign_keys"
          : null;
    if (incomplete) {
      setActiveTab(incomplete);
      setChecked(true);
      requestAnimationFrame(() => showFirstError(root.current));
      return;
    }
    setChecked(false);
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
      words,
    );
    const applied = plan.steps.slice(0, result.executed).map((s) => s.pendingId);
    newColumns.remove(applied);
    newIndexes.remove(applied);
    newFks.remove(applied);
    // Also reloads this view
    if (result.executed > 0) notifyTableChanged({ poolId, database: schema, table: tableName });
    setPlan(result.error === null ? null : { ...plan, steps: plan.steps.slice(result.executed), error: result.error });
  };

  const undoAll = async () => {
    if (
      !(await confirmAction({
        title: "Discard your changes?",
        description: `The additions to ${tableName} that aren't saved are lost.`,
        icon: Undo2,
        tone: "amber",
        confirmLabel: "Discard changes",
        cancelLabel: "Keep them",
        destructive: true,
      }))
    ) {
      return;
    }
    for (const list of [newColumns, newIndexes, newFks]) list.remove(list.items.map((i) => i.id));
    setChecked(false);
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
    !!structure?.columns.some((c) => c.is_primary_key) || newColumns.items.some((c) => c.isPrimaryKey);

  return (
    <div ref={root} className="surface-card relative flex h-full flex-col overflow-hidden">
      <div className="flex shrink-0 flex-wrap items-center gap-2 px-5 pt-4 pb-2">
        <h2 className="min-w-0 truncate font-display text-[17px] font-semibold">{tableName}</h2>
        <span className="text-xs text-muted-foreground">Structure{database && `, in ${database}`}</span>
        <span className="ml-auto">
          <Tip label="Reload structure" side="bottom">
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => !loading && void reload()}
              aria-label="Reload structure"
            >
              <RefreshIcon busy={loading} />
            </Button>
          </Tip>
        </span>
      </div>

      <div
        role="tablist"
        className="flex shrink-0 gap-1 overflow-x-auto border-b border-border px-4 pb-3 [scrollbar-width:none]"
      >
        {tabs.map((tab) => (
          <button
            key={tab.key}
            role="tab"
            aria-selected={activeTab === tab.key}
            onClick={() => setActiveTab(tab.key)}
            className={cn(
              "relative h-8 shrink-0 rounded-full px-3.5 text-[13px] whitespace-nowrap transition-colors",
              activeTab === tab.key ? "font-semibold text-blue-ink" : "font-medium text-ink-2 hover:text-foreground",
            )}
          >
            {activeTab === tab.key && (
              <motion.span
                layoutId={tabMarker}
                layoutDependency={activeTab}
                className="absolute inset-0 rounded-full bg-blue-soft"
                transition={GLIDE}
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

      <NoticeSlot className="px-4 pt-3">
        {error && !(loading && !structure) && (
          <Notice
            tone={structure ? "warning" : "danger"}
            title={
              structure ? "Couldn't reload. This may be out of date." : `Couldn't load the structure of ${tableName}`
            }
            action={
              <Button size="sm" variant="outline" onClick={() => void reload()}>
                Try again
              </Button>
            }
          >
            {error}
          </Notice>
        )}
      </NoticeSlot>

      <div key={activeTab} className="motion-page min-h-0 flex-1 overflow-auto px-2 pb-28">
        {!structure ? (
          error && !loading ? null : (
            <GridSkeleton label={`Loading the structure of ${tableName}`} />
          )
        ) : activeTab === "columns" ? (
          <ColumnsPanel
            columns={structure.columns}
            pending={newColumns}
            engine={engine}
            canAddPrimaryKey={engine !== "sqlite" && !structure.columns.some((c) => c.is_primary_key)}
            checked={checked}
            onDrop={(name) =>
              drop(
                "column",
                name,
                generateDropColumn(tableName, name, engine),
                "The column and its values are gone from",
              )
            }
          />
        ) : activeTab === "indexes" ? (
          <IndexesPanel
            tableName={tableName}
            indexes={structure.indexes}
            pending={{ ...newIndexes, items: indexesToAdd }}
            columns={ownColumns}
            checked={checked}
            canAddPrimaryKey={engine !== "sqlite" && !hasPrimaryKey}
            onDrop={(name) =>
              drop("index", name, generateDropIndex(tableName, name, engine), "The rows stay. Only the index goes from")
            }
          />
        ) : (
          <ForeignKeysPanel
            poolId={poolId}
            database={database}
            tableName={tableName}
            foreignKeys={structure.foreign_keys}
            pending={newFks}
            columns={ownColumns}
            checked={checked}
            editable={engine !== "sqlite"}
            onDrop={(name) =>
              drop(
                "foreign key",
                name,
                generateDropForeignKey(tableName, name, engine),
                "The rows stay. Only the link goes from",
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
        <ReviewAdditionsDialog
          statements={plan.steps.map((s) => s.sql)}
          target={target}
          running={running}
          error={plan.error}
          onSave={() => void execute()}
          onClose={() => setPlan(null)}
        />
      )}
    </div>
  );
}

// ── Shared parts ────────────────────────────────────────────────────

function PanelTable({ headers, children }: { headers: string[]; children: ReactNode }) {
  return (
    <table className="w-full border-collapse text-[13px]">
      <thead>
        <tr className="border-b border-border">
          {headers.map((label) => (
            <th key={label} className="px-3 py-2 text-left text-xs font-medium whitespace-nowrap text-ink-2">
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

function RowButton({ label, icon: Icon, onClick }: { label: string; icon: typeof Trash2; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      className="press grid size-7 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-danger-soft hover:text-danger-ink"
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

/** What a new line still needs */
function Missing({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="pt-1 text-xs text-danger-ink">
      {children}
    </p>
  );
}

const NEW_ROW = "animate-[ov-fade-in_260ms_ease-out] border-b border-border bg-almond-soft/50 align-top";

// ── Columns ─────────────────────────────────────────────────────────

function ColumnsPanel({
  columns,
  pending,
  engine,
  canAddPrimaryKey,
  checked,
  onDrop,
}: {
  columns: ColumnInfo[];
  pending: PendingList<ColumnDef>;
  engine: DbEngine;
  canAddPrimaryKey: boolean;
  checked: boolean;
  onDrop: (name: string) => void;
}) {
  return (
    <div className="overflow-x-auto">
      <PanelTable headers={["Name", "Type", "Length", "Key", "Empty", "Default", "Extra"]}>
        {columns.map((col) => {
          const { base, argument } = splitDataType(col.data_type);
          return (
            <tr key={col.name} className="border-b border-border hover:bg-well">
              <td className="px-3 py-1.5 font-medium">
                {col.is_primary_key && <Key className="mr-1.5 inline size-3.5 text-almond-ink" />}
                {col.name}
              </td>
              <td className="px-3 py-1.5">
                <Badge variant="secondary">{base}</Badge>
              </td>
              <td className="px-3 py-1.5 text-muted-foreground">{argument}</td>
              <td className="px-3 py-1.5">{col.is_primary_key && <Badge variant="almond">Yes</Badge>}</td>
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
                <RowButton label={`Drop column ${col.name}`} icon={Trash2} onClick={() => onDrop(col.name)} />
              </td>
            </tr>
          );
        })}

        {pending.items.map((col) => {
          const { base, argument } = splitDataType(col.dataType);
          return (
            <tr key={col.id} className={NEW_ROW}>
              <td className="px-3 py-1.5">
                <Input
                  autoFocus
                  aria-label="Column name"
                  value={col.name}
                  onChange={(e) => pending.update(col.id, { name: e.target.value })}
                  aria-invalid={(checked && !col.name.trim()) || undefined}
                  placeholder="Name this column"
                  spellCheck={false}
                  className="h-8 min-w-28 text-[13px]"
                />
                {checked && !col.name.trim() && <Missing>Name this column, or remove it</Missing>}
              </td>
              <td className="px-3 py-1.5">
                <ListField
                  label="Type"
                  placeholder="Type"
                  search="Find a type"
                  mono
                  typed
                  note="Or type your own"
                  value={base}
                  groups={typeGroups(engine)}
                  className="min-w-[120px]"
                  onChange={(type) => type !== base && pending.update(col.id, { dataType: withArgument(type, engine) })}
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
                    className="h-8 w-24 text-[13px]"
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
                  aria-label="Can be empty"
                  checked={col.nullable && !col.isPrimaryKey}
                  disabled={col.isPrimaryKey}
                  onCheckedChange={(checked) => pending.update(col.id, { nullable: checked === true })}
                />
              </td>
              <td className="px-3 py-1.5">
                <Input
                  aria-label="Default value as SQL"
                  value={col.defaultValue ?? ""}
                  onChange={(e) => pending.update(col.id, { defaultValue: e.target.value || null })}
                  placeholder="0 or 'text'"
                  className="h-8 min-w-28 text-[13px]"
                />
              </td>
              <td className="px-3 py-1.5">
                <Input
                  aria-label="Extra SQL"
                  value={col.extra ?? ""}
                  onChange={(e) => pending.update(col.id, { extra: e.target.value || null })}
                  placeholder="Extra SQL"
                  className="h-8 min-w-28 text-[13px]"
                />
              </td>
              <td className="px-3 py-1.5">
                <RowButton
                  label="Remove new column"
                  icon={X}
                  onClick={() => pending.discard(col.id, `Column${col.name ? ` “${col.name}”` : ""} removed`)}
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
            dataType: withArgument(engine === "sqlite" ? "TEXT" : "VARCHAR", engine),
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
  columns,
  checked,
  canAddPrimaryKey,
  onDrop,
}: {
  tableName: string;
  indexes: IndexInfo[];
  pending: PendingList<IndexDef>;
  columns: { name: string; type?: string }[];
  checked: boolean;
  canAddPrimaryKey: boolean;
  onDrop: (name: string) => void;
}) {
  const add = () => pending.add({ name: "", type: "INDEX", columns: [] });
  if (indexes.length === 0 && pending.items.length === 0) {
    return (
      <EmptyState
        icon={ListFilter}
        title="This table has no indexes"
        action={
          <Button size="sm" variant="secondary" onClick={add}>
            <Plus />
            Add index
          </Button>
        }
      />
    );
  }
  return (
    <div>
      <PanelTable headers={["Name", "Type", "Columns"]}>
        {indexes.map((idx) => (
          <tr key={idx.name} className="border-b border-border hover:bg-well">
            <td className="px-3 py-1.5 font-medium">{idx.name}</td>
            <td className="px-3 py-1.5">
              <Badge
                variant={
                  idx.index_type === "PRIMARY" ? "almond" : idx.index_type === "UNIQUE" ? "default" : "secondary"
                }
              >
                {INDEX_LABELS[idx.index_type] ?? idx.index_type}
              </Badge>
            </td>
            <td className="px-3 py-1.5 text-muted-foreground">{idx.columns.join(", ")}</td>
            <td className="px-3 py-1.5">
              {idx.index_type !== "PRIMARY" && (
                <RowButton label={`Drop index ${idx.name}`} icon={Trash2} onClick={() => onDrop(idx.name)} />
              )}
            </td>
          </tr>
        ))}

        {pending.items.map((idx) => (
          <tr key={idx.id} className={NEW_ROW}>
            <td className="px-3 py-1.5">
              {idx.type !== "PRIMARY" && (
                <Input
                  aria-label="Index name"
                  value={idx.name}
                  onChange={(e) => pending.update(idx.id, { name: e.target.value })}
                  placeholder={defaultIndexName(tableName, idx.columns)}
                  className="h-8 min-w-28 text-[13px]"
                />
              )}
            </td>
            <td className="px-3 py-1.5">
              <IndexTypeSelect
                value={idx.type}
                canBePrimary={canAddPrimaryKey || idx.type === "PRIMARY"}
                onChange={(type) => pending.update(idx.id, { type })}
                className="w-full min-w-28"
              />
            </td>
            <td className="px-3 py-1.5">
              <ColumnMultiSelect
                columns={columns}
                value={idx.columns}
                onChange={(next) => pending.update(idx.id, { columns: next })}
                invalid={checked && idx.columns.length === 0}
              />
              {checked && idx.columns.length === 0 && <Missing>Choose its columns, or remove it</Missing>}
            </td>
            <td className="px-3 py-1.5">
              <RowButton label="Remove new index" icon={X} onClick={() => pending.discard(idx.id, "Index removed")} />
            </td>
          </tr>
        ))}
      </PanelTable>
      <AddButton label="Add index" onClick={add} />
    </div>
  );
}

// ── Foreign keys ────────────────────────────────────────────────────

function ForeignKeysPanel({
  poolId,
  database,
  tableName,
  foreignKeys,
  pending,
  columns,
  checked,
  editable,
  onDrop,
}: {
  poolId: string;
  database: string | undefined;
  tableName: string;
  foreignKeys: ForeignKeyInfo[];
  pending: PendingList<ForeignKeyDef>;
  columns: { name: string; type?: string }[];
  checked: boolean;
  /** SQLite can't add or drop foreign keys of an existing table */
  editable: boolean;
  onDrop: (name: string) => void;
}) {
  const add = () =>
    pending.add({
      name: "",
      column: "",
      refTable: "",
      refColumn: "",
      onDelete: "NO ACTION",
      onUpdate: "NO ACTION",
    });
  if (foreignKeys.length === 0 && pending.items.length === 0) {
    return (
      <EmptyState
        icon={Link2}
        title="This table has no foreign keys"
        description={editable ? undefined : "SQLite sets foreign keys only when a table is created."}
        action={
          editable && (
            <Button size="sm" variant="secondary" onClick={add}>
              <Plus />
              Add foreign key
            </Button>
          )
        }
      />
    );
  }
  return (
    <div className="overflow-x-auto">
      <PanelTable headers={["Name", "Column", "References", "On delete", "On update"]}>
        {foreignKeys.map((fk, i) => (
          // A key over several columns has one row per column
          <tr key={i} className="border-b border-border hover:bg-well">
            <td className="px-3 py-1.5 font-medium">{fk.name}</td>
            <td className="px-3 py-1.5">{fk.column}</td>
            <td className="px-3 py-1.5 text-muted-foreground">
              {fk.ref_table}.{fk.ref_column}
            </td>
            <td className="px-3 py-1.5 text-muted-foreground">{actionLabel(fk.on_delete)}</td>
            <td className="px-3 py-1.5 text-muted-foreground">{actionLabel(fk.on_update)}</td>
            <td className="px-3 py-1.5">
              {editable && (
                <RowButton label={`Drop foreign key ${fk.name}`} icon={Trash2} onClick={() => onDrop(fk.name)} />
              )}
            </td>
          </tr>
        ))}

        {pending.items.map((fk) => {
          const missing = checked && !keyIsComplete(fk);
          return (
            <tr key={fk.id} className={NEW_ROW}>
              <td className="px-3 py-1.5">
                <Input
                  aria-label="Foreign key name"
                  value={fk.name}
                  onChange={(e) => pending.update(fk.id, { name: e.target.value })}
                  placeholder={defaultForeignKeyName(tableName, fk.column || "column")}
                  className="h-8 min-w-28 text-[13px]"
                />
                {missing && <Missing>Fill in the rest, or remove it</Missing>}
              </td>
              <td className="min-w-32 px-3 py-1.5">
                <OwnColumnField
                  value={fk.column}
                  onChange={(column) => pending.update(fk.id, { column })}
                  columns={columns}
                  invalid={missing}
                />
              </td>
              <td className="px-3 py-1.5">
                <div className="grid min-w-64 grid-cols-2 gap-1.5">
                  <ReferenceFields
                    poolId={poolId}
                    database={database}
                    fk={fk}
                    onChange={(patch) => pending.update(fk.id, patch)}
                    own={{ name: tableName, columns }}
                    invalid={missing}
                  />
                </div>
              </td>
              <td className="px-3 py-1.5">
                <KeyActionSelect
                  label="On delete"
                  value={fk.onDelete}
                  onChange={(onDelete) => pending.update(fk.id, { onDelete })}
                />
              </td>
              <td className="px-3 py-1.5">
                <KeyActionSelect
                  label="On update"
                  value={fk.onUpdate}
                  onChange={(onUpdate) => pending.update(fk.id, { onUpdate })}
                />
              </td>
              <td className="px-3 py-1.5">
                <RowButton
                  label="Remove new foreign key"
                  icon={X}
                  onClick={() => pending.discard(fk.id, "Foreign key removed")}
                />
              </td>
            </tr>
          );
        })}
      </PanelTable>
      {editable ? (
        <AddButton label="Add foreign key" onClick={add} />
      ) : (
        <p className="p-3 text-[13px] text-muted-foreground">SQLite sets foreign keys only when a table is created.</p>
      )}
    </div>
  );
}
