import { useState } from "react";
import { ChevronLeft, ChevronRight, Loader2, Play, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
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
import { confirmAction } from "@/lib/confirm";
import { executeDdl } from "@/lib/dbApi";
import {
  defaultForeignKeyName,
  defaultIndexName,
  generateCreateTable,
  isMysql,
  joinStatements,
  type ColumnDef,
  type ForeignKeyDef,
  type IndexDef,
} from "@/lib/ddlGenerator";
import { errorText } from "@/lib/errors";
import type { DbEngine } from "@/stores/dbStore";
import { DbDialog } from "../DbDialog";
import { ColumnMultiSelect } from "./ColumnMultiSelect";
import { DdlError } from "./DdlPreviewModal";

interface CreateTableWizardProps {
  poolId: string;
  engine: DbEngine;
  database?: string;
  onClose: () => void;
  onCreated: () => void;
}

const STEPS = ["name", "columns", "constraints", "preview"] as const;
type Step = (typeof STEPS)[number];

function replaceAt<T>(items: T[], index: number, patch: Partial<T>): T[] {
  return items.map((item, i) => (i === index ? { ...item, ...patch } : item));
}

export function CreateTableWizard({
  poolId,
  engine,
  database,
  onClose,
  onCreated,
}: CreateTableWizardProps) {
  const mysql = isMysql(engine);
  const [step, setStep] = useState<Step>("name");
  const [name, setName] = useState("");
  const [columns, setColumns] = useState<ColumnDef[]>([
    {
      name: "id",
      dataType: engine === "postgresql" ? "SERIAL" : engine === "sqlite" ? "INTEGER" : "INT",
      nullable: false,
      isPrimaryKey: true,
      defaultValue: null,
      extra: mysql ? "AUTO_INCREMENT" : null,
    },
  ]);
  const [indexDefs, setIndexes] = useState<IndexDef[]>([]);
  const [foreignKeys, setForeignKeys] = useState<ForeignKeyDef[]>([]);
  const [running, setRunning] = useState(false);
  /** How many statements ran before one failed */
  const [executed, setExecuted] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const stepIndex = STEPS.indexOf(step);
  const tableName = name.trim();
  const columnNames = columns.map((c) => c.name.trim());
  // Going back and renaming or removing a column takes it out of the indexes
  const indexes = indexDefs.map((idx) => ({
    ...idx,
    columns: idx.columns.filter((c) => columnNames.includes(c)),
  }));
  const statements = generateCreateTable(tableName, columns, indexes, foreignKeys, engine);
  // The first statement creates the table. After that the form can't change it anymore.
  const tableExists = executed > 0;

  const problem =
    step === "name"
      ? !tableName && "Name the table to continue."
      : step === "columns"
        ? columns.length === 0
          ? "Add at least one column."
          : columns.some((c) => !c.name.trim() || !c.dataType.trim()) &&
            "Every column needs a name and a type."
        : step === "constraints" &&
          (indexes.some((i) => i.columns.length === 0)
            ? "Choose the columns of every index, or remove it."
            : foreignKeys.some(
                (f) => !f.column.trim() || !f.refTable.trim() || !f.refColumn.trim(),
              ) && "Fill in every foreign key, or remove it.");

  const close = async () => {
    if (tableExists) return onCreated();
    const started = tableName || columns.length !== 1;
    if (
      started &&
      !(await confirmAction({
        title: "Discard this table?",
        description: "The table has not been created. What you filled in will be lost.",
        confirmLabel: "Discard table",
        destructive: true,
      }))
    ) {
      return;
    }
    onClose();
  };

  const execute = async () => {
    setRunning(true);
    setError(null);
    try {
      const result = await executeDdl({
        poolId,
        database: database ?? null,
        statements: statements.slice(executed),
      });
      if (result.error === null) {
        toast.success(`Table ${tableName} created`);
        onCreated();
        return;
      }
      setExecuted(executed + result.executed);
      setError(result.error);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setRunning(false);
    }
  };

  return (
    <DbDialog
      title={`Create table${database ? ` in ${database}` : ""} (step ${stepIndex + 1} of ${STEPS.length})`}
      busy={running}
      onClose={() => void close()}
      className="sm:max-w-2xl"
      footer={
        <>
          <Button
            variant="ghost"
            size="sm"
            className="mr-auto gap-1 text-xs"
            onClick={() => setStep(STEPS[stepIndex - 1])}
            disabled={stepIndex === 0 || running || tableExists}
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            Back
          </Button>
          {problem && <span className="text-xs text-muted-foreground">{problem}</span>}
          {step === "preview" ? (
            <Button
              size="sm"
              className="gap-1 text-xs"
              onClick={() => void execute()}
              disabled={running}
            >
              {running ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
              {running ? "Creating..." : tableExists ? "Run the rest again" : "Create table"}
            </Button>
          ) : (
            <Button
              size="sm"
              className="gap-1 text-xs"
              onClick={() => setStep(STEPS[stepIndex + 1])}
              disabled={!!problem}
            >
              Next
              <ChevronRight className="h-3.5 w-3.5" />
            </Button>
          )}
        </>
      }
    >
      {step === "name" && (
        <div className="space-y-2">
          <label
            htmlFor="new-table-name"
            className="block text-xs font-medium text-muted-foreground"
          >
            Table name
          </label>
          <Input
            id="new-table-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !problem) setStep("columns");
            }}
            placeholder="my_table"
            className="text-sm"
            autoFocus
          />
        </div>
      )}

      {step === "columns" && (
        <div className="space-y-2">
          {columns.map((col, i) => (
            <div key={i} className="flex items-center gap-1.5 rounded-lg bg-muted/60 p-1.5">
              <Input
                aria-label="Column name"
                value={col.name}
                onChange={(e) => setColumns(replaceAt(columns, i, { name: e.target.value }))}
                placeholder="name"
                className="h-7 flex-1 text-xs"
              />
              <Input
                aria-label="Type"
                value={col.dataType}
                onChange={(e) => setColumns(replaceAt(columns, i, { dataType: e.target.value }))}
                placeholder="type"
                className="h-7 w-32 text-xs"
              />
              <label className="flex items-center gap-1 text-[10px] text-muted-foreground">
                <Checkbox
                  checked={col.isPrimaryKey}
                  onCheckedChange={(v) =>
                    setColumns(replaceAt(columns, i, { isPrimaryKey: v === true }))
                  }
                />
                PK
              </label>
              {mysql && (
                <label className="flex items-center gap-1 text-[10px] text-muted-foreground">
                  <Checkbox
                    checked={col.extra !== null}
                    onCheckedChange={(v) =>
                      setColumns(
                        replaceAt(columns, i, { extra: v === true ? "AUTO_INCREMENT" : null }),
                      )
                    }
                  />
                  Auto
                </label>
              )}
              <label className="flex items-center gap-1 text-[10px] text-muted-foreground">
                <Checkbox
                  checked={col.nullable && !col.isPrimaryKey}
                  disabled={col.isPrimaryKey}
                  onCheckedChange={(v) =>
                    setColumns(replaceAt(columns, i, { nullable: v === true }))
                  }
                />
                Null
              </label>
              <Input
                aria-label="Default value as SQL"
                title="A SQL value, such as 0 or 'text'"
                value={col.defaultValue ?? ""}
                onChange={(e) =>
                  setColumns(replaceAt(columns, i, { defaultValue: e.target.value || null }))
                }
                placeholder="default"
                className="h-7 w-24 text-xs"
              />
              <RemoveButton
                label="Remove column"
                onClick={() => setColumns(columns.filter((_, n) => n !== i))}
              />
            </div>
          ))}
          <AddButton
            label="Add column"
            onClick={() =>
              setColumns([
                ...columns,
                {
                  name: "",
                  dataType: engine === "sqlite" ? "TEXT" : "VARCHAR(255)",
                  nullable: true,
                  isPrimaryKey: false,
                  defaultValue: null,
                  extra: null,
                },
              ])
            }
          />
        </div>
      )}

      {step === "constraints" && (
        <>
          <div className="space-y-1.5">
            <div className="text-xs font-medium text-muted-foreground">Indexes</div>
            {indexes.map((idx, i) => (
              <div key={i} className="flex items-center gap-1.5 rounded-lg bg-muted/60 p-1.5">
                <Input
                  aria-label="Index name"
                  value={idx.name}
                  onChange={(e) => setIndexes(replaceAt(indexes, i, { name: e.target.value }))}
                  placeholder={defaultIndexName(tableName, idx.columns)}
                  className="h-7 flex-1 text-xs"
                />
                <Select
                  value={idx.type}
                  onValueChange={(v) =>
                    setIndexes(replaceAt(indexes, i, { type: v as IndexDef["type"] }))
                  }
                >
                  <SelectTrigger aria-label="Index type" className="h-7 w-24 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="INDEX">INDEX</SelectItem>
                    <SelectItem value="UNIQUE">UNIQUE</SelectItem>
                  </SelectContent>
                </Select>
                <ColumnMultiSelect
                  columns={columnNames}
                  value={idx.columns}
                  onChange={(value) => setIndexes(replaceAt(indexes, i, { columns: value }))}
                  className="h-7 flex-1"
                />
                <RemoveButton
                  label="Remove index"
                  onClick={() => setIndexes(indexes.filter((_, n) => n !== i))}
                />
              </div>
            ))}
            <AddButton
              label="Add index"
              onClick={() => setIndexes([...indexes, { name: "", type: "INDEX", columns: [] }])}
            />
          </div>

          <div className="space-y-1.5">
            <div className="text-xs font-medium text-muted-foreground">Foreign keys</div>
            {foreignKeys.map((fk, i) => {
              const field = (
                key: "name" | "column" | "refTable" | "refColumn",
                label: string,
                placeholder: string,
              ) => (
                <Input
                  aria-label={label}
                  value={fk[key]}
                  onChange={(e) =>
                    setForeignKeys(replaceAt(foreignKeys, i, { [key]: e.target.value }))
                  }
                  placeholder={placeholder}
                  className="h-7 w-0 flex-1 text-xs"
                />
              );
              return (
                <div key={i} className="flex items-center gap-1.5 rounded-lg bg-muted/60 p-1.5">
                  {field(
                    "name",
                    "Foreign key name",
                    defaultForeignKeyName(tableName, fk.column || "column"),
                  )}
                  {field("column", "Column", "column")}
                  <span className="text-[10px] text-muted-foreground">→</span>
                  {field("refTable", "Referenced table", "table")}
                  {field("refColumn", "Referenced column", "column")}
                  <RemoveButton
                    label="Remove foreign key"
                    onClick={() => setForeignKeys(foreignKeys.filter((_, n) => n !== i))}
                  />
                </div>
              );
            })}
            <AddButton
              label="Add foreign key"
              onClick={() =>
                setForeignKeys([
                  ...foreignKeys,
                  {
                    name: "",
                    column: "",
                    refTable: "",
                    refColumn: "",
                    onDelete: "NO ACTION",
                    onUpdate: "NO ACTION",
                  },
                ])
              }
            />
          </div>
        </>
      )}

      {step === "preview" && (
        <>
          {tableExists && (
            <p className="text-xs text-muted-foreground">
              The table was created, but not everything after it. Run the rest again, or close and
              finish in the table's structure tab.
            </p>
          )}
          <DdlError error={error} />
          <pre className="whitespace-pre-wrap break-words rounded-lg bg-muted p-3 font-mono text-xs leading-relaxed text-foreground">
            {joinStatements(statements.slice(executed))}
          </pre>
        </>
      )}
    </DbDialog>
  );
}

function AddButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button variant="ghost" size="sm" className="h-7 gap-1 text-xs" onClick={onClick}>
      <Plus className="h-3 w-3" />
      {label}
    </Button>
  );
}

function RemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      aria-label={label}
      title={label}
      onClick={onClick}
      className="rounded p-1 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
    >
      <Trash2 className="h-3 w-3" />
    </button>
  );
}
