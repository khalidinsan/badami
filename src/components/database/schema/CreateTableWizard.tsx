import { useRef, useState, type ReactNode } from "react";
import { AnimatePresence } from "framer-motion";
import { ArrowLeft, ArrowRight, Plus, Table2, Trash2 } from "lucide-react";
import { v4 as uuidv4 } from "uuid";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ListRow, showFirstError, StepSlide } from "@/components/ui/motion";
import { Notice } from "@/components/ui/notice";
import { confirmAction } from "@/lib/confirm";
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
import { cn } from "@/lib/utils";
import { useDbStore, type DbEngine } from "@/stores/dbStore";
import { DbDialog } from "../DbDialog";
import { SqlBlock } from "../SqlBlock";
import { removeWithUndo } from "../undoRemoval";
import { ColumnMultiSelect } from "./ColumnMultiSelect";
import { IndexTypeSelect, keyIsComplete, OwnColumnField, ReferenceFields } from "./keyFields";
import { ListField } from "./ListField";
import { splitDataType, typeGroups, withArgument } from "./sqlTypes";
import { Stepper } from "./Stepper";
import { useDdlRun } from "./useDdlRun";

interface CreateTableWizardProps {
  poolId: string;
  engine: DbEngine;
  database?: string;
  onClose: () => void;
  onCreated: () => void;
}

const STEPS = ["Name", "Columns", "Indexes and keys", "Review"];
const [NAME, COLUMNS, KEYS, REVIEW] = [0, 1, 2, 3];

/** A line of the form, so it keeps its place in motion and Undo */
type Line<T> = T & { id: string };
const line = <T,>(item: T): Line<T> => ({ ...item, id: uuidv4() });
const patched = <T,>(items: Line<T>[], id: string, patch: Partial<T>): Line<T>[] =>
  items.map((item) => (item.id === id ? { ...item, ...patch } : item));

export function CreateTableWizard({
  poolId,
  engine,
  database,
  onClose,
  onCreated,
}: CreateTableWizardProps) {
  const mysql = isMysql(engine);
  const connection = useDbStore((s) => s.connections.find((c) => c.id === poolId)?.name);
  const [step, setStep] = useState(NAME);
  /** Next was pressed too early in this step */
  const [checked, setChecked] = useState(false);
  const [name, setName] = useState("");
  const [columns, setColumns] = useState<Line<ColumnDef>[]>(() => [
    line({
      name: "id",
      dataType: engine === "postgresql" ? "SERIAL" : engine === "sqlite" ? "INTEGER" : "INT",
      nullable: false,
      isPrimaryKey: true,
      defaultValue: null,
      extra: mysql ? "AUTO_INCREMENT" : null,
    }),
  ]);
  const [indexDefs, setIndexes] = useState<Line<IndexDef>[]>([]);
  const [foreignKeys, setForeignKeys] = useState<Line<ForeignKeyDef>[]>([]);
  const { running, run } = useDdlRun(poolId, database ?? null);
  /** How many statements ran before one failed */
  const [executed, setExecuted] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const body = useRef<HTMLDivElement>(null);

  const tableName = name.trim();
  const ownColumns = columns
    .filter((c) => c.name.trim())
    .map((c) => ({ name: c.name.trim(), type: c.dataType }));
  // Going back and renaming or removing a column takes it out of the indexes
  const indexes = indexDefs.map((idx) => ({
    ...idx,
    columns: idx.columns.filter((c) => ownColumns.some((own) => own.name === c)),
  }));
  const statements = generateCreateTable(tableName, columns, indexes, foreignKeys, engine);
  // The first statement creates the table. After that the form can't change it anymore.
  const tableExists = executed > 0;

  const blocked =
    step === NAME
      ? !tableName
      : step === COLUMNS
        ? columns.length === 0 || columns.some((c) => !c.name.trim() || !c.dataType.trim())
        : step === KEYS && (indexes.some((i) => i.columns.length === 0) || !foreignKeys.every(keyIsComplete));

  const go = (next: number) => {
    setChecked(false);
    setStep(next);
  };
  const next = () => {
    if (!blocked) return go(step + 1);
    setChecked(true);
    requestAnimationFrame(() => showFirstError(body.current));
  };

  const close = async () => {
    if (tableExists) return onCreated();
    const started = tableName || columns.length !== 1;
    if (
      started &&
      !(await confirmAction({
        title: "Discard this table?",
        description: "It isn't created yet. What you filled in is lost.",
        icon: Table2,
        tone: "amber",
        confirmLabel: "Discard table",
        cancelLabel: "Keep editing",
        destructive: true,
      }))
    ) {
      return;
    }
    onClose();
  };

  const finishLater = () => {
    onCreated();
    useDbStore.getState().openTab({ type: "table", title: tableName, connectionId: poolId, tableName, database });
  };

  const execute = async () => {
    setError(null);
    const result = await run(statements.slice(executed), {
      running: `Creating ${tableName}`,
      done: `Table ${tableName} created`,
      failed: tableExists ? `Couldn't finish ${tableName}` : `Couldn't create ${tableName}`,
    });
    if (result.error === null) {
      onCreated();
      return;
    }
    setExecuted(executed + result.executed);
    setError(result.error);
  };

  const place = `${database ?? "the database"}${connection ? `, on ${connection}` : ""}`;

  return (
    <DbDialog
      title="Create table"
      description={
        step === NAME ? `In ${place}.` : step === REVIEW ? `This SQL runs in ${place}.` : `${tableName} in ${database ?? "the database"}`
      }
      icon={Table2}
      busy={running}
      onClose={() => void close()}
      size="xl"
      height={352}
      top={<Stepper steps={STEPS} current={step} />}
      left={
        step > NAME &&
        !tableExists && (
          <Button
            variant="ghost"
            className="text-blue-ink hover:text-blue-ink"
            onClick={() => go(step - 1)}
            disabled={running}
          >
            <ArrowLeft />
            {STEPS[step - 1]}
          </Button>
        )
      }
      footer={
        <>
          <Button variant="ghost" onClick={tableExists ? finishLater : () => void close()} disabled={running}>
            {tableExists ? "Finish later" : "Cancel"}
          </Button>
          {step === REVIEW ? (
            <Button onClick={() => void execute()} loading={running}>
              {running ? "Creating" : tableExists ? "Run the rest again" : "Create table"}
            </Button>
          ) : (
            <Button onClick={next}>Next</Button>
          )}
        </>
      }
    >
      <div ref={body}>
        <StepSlide step={step}>
          {step === NAME && (
            <Field
              label="Table name"
              hint="Small letters and underscores are easiest to type later"
              error={checked && !tableName && "Give the table a name"}
            >
              {(control) => (
                <Input
                  {...control}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && next()}
                  placeholder="my_table"
                  spellCheck={false}
                  autoComplete="off"
                  autoFocus
                />
              )}
            </Field>
          )}

          {step === COLUMNS && (
            <>
              <div className="overflow-x-auto rounded-2xl bg-well px-3 py-2">
                <div className="min-w-[580px]">
                  <div className={cn(columnGrid(mysql), "pb-1 text-[11px] font-medium text-muted-foreground")}>
                    <span>Name</span>
                    <span>Type</span>
                    <span className="text-center">Key</span>
                    {mysql && <span className="text-center">Auto</span>}
                    <span className="text-center">Empty</span>
                    <span>Default</span>
                    <span />
                  </div>
                  <AnimatePresence initial={false}>
                    {columns.map((col) => (
                      <ListRow key={col.id}>
                        <ColumnLine
                          column={col}
                          engine={engine}
                          checked={checked}
                          onChange={(patch) => setColumns((all) => patched(all, col.id, patch))}
                          onRemove={() => removeWithUndo(setColumns, col, `Column${col.name ? ` “${col.name}”` : ""} removed`)}
                        />
                      </ListRow>
                    ))}
                  </AnimatePresence>
                  {columns.length === 0 && (
                    <p
                      role="status"
                      className={cn("py-4 text-center text-xs", checked ? "text-danger-ink" : "text-muted-foreground")}
                    >
                      A table needs at least one column
                    </p>
                  )}
                </div>
              </div>
              <AddButton
                label="Add column"
                onClick={() =>
                  setColumns((all) => [
                    ...all,
                    line({
                      name: "",
                      dataType: withArgument(engine === "sqlite" ? "TEXT" : "VARCHAR", engine),
                      nullable: true,
                      isPrimaryKey: false,
                      defaultValue: null,
                      extra: null,
                    }),
                  ])
                }
              />
            </>
          )}

          {step === KEYS && (
            <div className="space-y-5">
              <section>
                <h3 className="pb-1.5 text-xs font-semibold">Indexes</h3>
                <AnimatePresence initial={false}>
                  {indexes.map((idx) => {
                    const missing = checked && idx.columns.length === 0;
                    return (
                      <ListRow key={idx.id} className="pb-1.5">
                        <div className="rounded-2xl bg-well p-2.5">
                          <div className="flex items-center gap-2">
                            <Input
                              aria-label="Index name"
                              value={idx.name}
                              onChange={(e) => setIndexes((all) => patched(all, idx.id, { name: e.target.value }))}
                              placeholder={defaultIndexName(tableName, idx.columns)}
                              className="h-8 flex-1 text-[13px]"
                            />
                            <IndexTypeSelect
                              value={idx.type}
                              onChange={(type) => setIndexes((all) => patched(all, idx.id, { type }))}
                              className="w-28"
                            />
                            <ColumnMultiSelect
                              columns={ownColumns}
                              value={idx.columns}
                              onChange={(value) => setIndexes((all) => patched(all, idx.id, { columns: value }))}
                              invalid={missing}
                              className="flex-1"
                            />
                            <RemoveButton
                              label="Remove index"
                              onClick={() => removeWithUndo(setIndexes, idx, "Index removed")}
                            />
                          </div>
                          {missing && <Missing>Choose its columns, or remove it</Missing>}
                        </div>
                      </ListRow>
                    );
                  })}
                </AnimatePresence>
                <AddButton
                  label="Add index"
                  onClick={() => setIndexes((all) => [...all, line({ name: "", type: "INDEX", columns: [] })])}
                />
              </section>

              <section>
                <h3 className="pb-1.5 text-xs font-semibold">Foreign keys</h3>
                <AnimatePresence initial={false}>
                  {foreignKeys.map((fk) => {
                    const missing = checked && !keyIsComplete(fk);
                    return (
                      <ListRow key={fk.id} className="pb-1.5">
                        <div className="rounded-2xl bg-well p-2.5">
                          <div className="flex items-center gap-2">
                            <Input
                              aria-label="Foreign key name"
                              value={fk.name}
                              onChange={(e) => setForeignKeys((all) => patched(all, fk.id, { name: e.target.value }))}
                              placeholder={defaultForeignKeyName(tableName, fk.column || "column")}
                              className="h-8 w-0 flex-1 text-[13px]"
                            />
                            <div className="grid flex-[3] grid-cols-[1fr_auto_1fr_1fr] items-center gap-2">
                              <OwnColumnField
                                value={fk.column}
                                onChange={(column) => setForeignKeys((all) => patched(all, fk.id, { column }))}
                                columns={ownColumns}
                                invalid={missing}
                              />
                              <ArrowRight aria-label="refers to" className="size-3.5 shrink-0 text-muted-foreground" />
                              <ReferenceFields
                                poolId={poolId}
                                database={database}
                                fk={fk}
                                onChange={(patch) => setForeignKeys((all) => patched(all, fk.id, patch))}
                                own={{ name: tableName, columns: ownColumns }}
                                invalid={missing}
                              />
                            </div>
                            <RemoveButton
                              label="Remove foreign key"
                              onClick={() => removeWithUndo(setForeignKeys, fk, "Foreign key removed")}
                            />
                          </div>
                          {missing && <Missing>Fill in the rest, or remove it</Missing>}
                        </div>
                      </ListRow>
                    );
                  })}
                </AnimatePresence>
                <AddButton
                  label="Add foreign key"
                  onClick={() =>
                    setForeignKeys((all) => [
                      ...all,
                      line({
                        name: "",
                        column: "",
                        refTable: "",
                        refColumn: "",
                        onDelete: "NO ACTION",
                        onUpdate: "NO ACTION",
                      }),
                    ])
                  }
                />
              </section>
            </div>
          )}

          {step === REVIEW && (
            <div className="space-y-4">
              {error && (
                <Notice
                  title={tableExists ? "The table was created, but not all of it" : "Couldn't create the table"}
                  raw={error}
                >
                  {tableExists && "Only what's left is shown below."}
                </Notice>
              )}
              <SqlBlock>{joinStatements(statements.slice(executed))}</SqlBlock>
            </div>
          )}
        </StepSlide>
      </div>
    </DbDialog>
  );
}

const columnGrid = (mysql: boolean) =>
  cn(
    "grid items-center gap-2",
    mysql ? "grid-cols-[1.4fr_1.3fr_36px_36px_40px_88px_28px]" : "grid-cols-[1.4fr_1.3fr_36px_40px_88px_28px]",
  );

function ColumnLine({
  column: col,
  engine,
  checked,
  onChange,
  onRemove,
}: {
  column: ColumnDef;
  engine: DbEngine;
  checked: boolean;
  onChange: (patch: Partial<ColumnDef>) => void;
  onRemove: () => void;
}) {
  const mysql = isMysql(engine);
  const { base } = splitDataType(col.dataType);
  const unnamed = checked && !col.name.trim();
  return (
    <div className="py-1">
      <div className={columnGrid(mysql)}>
        <Input
          aria-label="Column name"
          aria-invalid={unnamed || undefined}
          value={col.name}
          onChange={(e) => onChange({ name: e.target.value })}
          placeholder="Name this column"
          spellCheck={false}
          autoFocus={!col.name}
          className="h-8 text-[13px]"
        />
        <ListField
          label="Type"
          placeholder="Type"
          search="Find a type"
          mono
          typed
          note="Or type your own, such as varchar(40)"
          value={col.dataType}
          selected={base}
          groups={typeGroups(engine)}
          onChange={(type) => type !== base && onChange({ dataType: withArgument(type, engine) })}
        />
        <Checkbox
          aria-label="Primary key"
          className="mx-auto"
          checked={col.isPrimaryKey}
          onCheckedChange={(v) => onChange({ isPrimaryKey: v === true })}
        />
        {mysql && (
          <Checkbox
            aria-label="Counts up by itself"
            className="mx-auto"
            checked={col.extra !== null}
            onCheckedChange={(v) => onChange({ extra: v === true ? "AUTO_INCREMENT" : null })}
          />
        )}
        <Checkbox
          aria-label="Can be empty"
          className="mx-auto"
          checked={col.nullable && !col.isPrimaryKey}
          disabled={col.isPrimaryKey}
          onCheckedChange={(v) => onChange({ nullable: v === true })}
        />
        <Input
          aria-label="Default value as SQL, such as 0 or 'text'"
          value={col.defaultValue ?? ""}
          onChange={(e) => onChange({ defaultValue: e.target.value || null })}
          placeholder="None"
          spellCheck={false}
          className="h-8 px-2.5 text-[13px]"
        />
        <RemoveButton label="Remove column" onClick={onRemove} />
      </div>
      {unnamed && <Missing>Name this column, or remove it</Missing>}
    </div>
  );
}

function Missing({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="pt-1.5 text-xs text-danger-ink">
      {children}
    </p>
  );
}

function AddButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button variant="ghost" size="sm" className="mt-1 -ml-1 text-blue-ink hover:text-blue-ink" onClick={onClick}>
      <Plus />
      {label}
    </Button>
  );
}

function RemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="press grid size-7 shrink-0 place-items-center rounded-full text-muted-foreground outline-none hover:bg-danger-soft hover:text-danger-ink focus-visible:ring-2 focus-visible:ring-ring"
    >
      <Trash2 className="size-3.5" />
    </button>
  );
}
