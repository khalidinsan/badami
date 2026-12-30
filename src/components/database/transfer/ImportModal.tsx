import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  ArrowLeft,
  ArrowRight,
  Ban,
  Download,
  FileCode,
  FileSpreadsheet,
  SkipForward,
  Table2,
  Undo2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { showFirstError, StepSlide } from "@/components/ui/motion";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { LoadingState } from "@/components/ui/view-state";
import { useDbSchema } from "@/hooks/useDbSchema";
import { notifyTableChanged } from "@/hooks/useTableData";
import { useTableStructure } from "@/hooks/useTableStructure";
import { confirmAction } from "@/lib/confirm";
import {
  importCsv,
  importSql,
  matchColumns,
  previewCsv,
  previewSql,
  type CsvPreview,
  type SqlPreview,
} from "@/lib/dbApi";
import { errorText } from "@/lib/errors";
import { useDbStore } from "@/stores/dbStore";
import { CellValue } from "../CellValue";
import { ChoiceTiles } from "../ChoiceTiles";
import { DbDialog } from "../DbDialog";
import { PathInput } from "../PathInput";
import { Stepper } from "../schema/Stepper";
import { summarizeImport, TransferEnd, TransferRunning, type TransferSummary } from "./TransferProgress";
import { useTrackedTransfer, type TransferVisibility } from "./useTrackedTransfer";

type ImportFormat = "csv" | "sql";

interface ImportModalProps extends TransferVisibility {
  poolId: string;
  database?: string;
  onComplete?: () => void;
}

const FORMATS = [
  { value: "csv", label: "CSV", sub: "Into one table", lead: <FileSpreadsheet className="size-5" /> },
  { value: "sql", label: "SQL", sub: "Runs a whole file", lead: <FileCode className="size-5" /> },
] satisfies { value: ImportFormat; label: string; sub: string; lead: React.ReactNode }[];

const SEPARATORS = [
  { value: ",", label: "Comma", mark: "," },
  { value: "\t", label: "Tab", mark: "⇥" },
  { value: ";", label: "Semicolon", mark: ";" },
  { value: "|", label: "Pipe", mark: "|" },
];
const Mark = ({ children }: { children: string }) => (
  <span className="grid size-6 shrink-0 place-items-center rounded-lg bg-track font-mono text-xs font-semibold text-ink-2">
    {children}
  </span>
);

const SKIP = "__skip__";

/** Reads the file again whenever `load` changes. Older answers are ignored. */
function useFilePreview<T>(load: (() => Promise<T>) | null) {
  const [state, setState] = useState<{ data: T | null; error: string | null }>({
    data: null,
    error: null,
  });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let stale = false;
    setState({ data: null, error: null });
    load?.().then(
      (data) => !stale && setState({ data, error: null }),
      (err) => !stale && setState({ data: null, error: errorText(err) }),
    );
    return () => {
      stale = true;
    };
  }, [load, attempt]);
  return { ...state, retry: () => setAttempt((n) => n + 1) };
}

export function ImportModal({
  poolId,
  database,
  onClose,
  onComplete,
  hidden,
  onHiddenChange,
}: ImportModalProps) {
  const schema = database ?? null;
  const connectionName = useDbStore((s) => s.connections.find((c) => c.id === poolId)?.name);
  const target = [connectionName, database].filter(Boolean).join(" / ") || "this database";
  const { running, cancelling, cancelError, progress, run, cancel } = useTrackedTransfer(
    "import",
    `the running import into ${target}`,
    { hidden, onHiddenChange, onClose },
  );

  const [format, setFormat] = useState<ImportFormat>("csv");
  const [step, setStep] = useState<"file" | "mapping">("file");
  const [filePath, setFilePath] = useState("");
  const [delimiter, setDelimiter] = useState(",");
  const [table, setTable] = useState("");
  /** What the user picked instead of the matching column. Null skips the header. */
  const [overrides, setOverrides] = useState<Record<string, string | null>>({});
  const [stopOnError, setStopOnError] = useState(true);
  const [error, setError] = useState<{ title: string; reason: string } | null>(null);
  /** The main button was pressed too early */
  const [checked, setChecked] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const [summary, setSummary] = useState<TransferSummary | null>(null);

  // ── What to import, and into what ───────────────────────────────

  const { tables, listTables } = useDbSchema();
  const [tablesError, setTablesError] = useState<string | null>(null);
  const loadTables = useCallback(async () => {
    setTablesError(null);
    try {
      await listTables(poolId, database);
    } catch (err) {
      setTablesError(errorText(err));
    }
  }, [poolId, database, listTables]);
  useEffect(() => {
    void loadTables();
  }, [loadTables]);

  const structure = useTableStructure(poolId, schema, table || null);
  const columns = structure.structure?.columns;

  const csv = useFilePreview<CsvPreview>(
    useMemo(
      () =>
        format === "csv" && filePath
          ? () => previewCsv({ filePath, delimiter, maxRows: 5 })
          : null,
      [format, filePath, delimiter],
    ),
  );
  const sql = useFilePreview<SqlPreview>(
    useMemo(
      () => (format === "sql" && filePath ? () => previewSql({ poolId, filePath }) : null),
      [format, filePath, poolId],
    ),
  );
  const preview = format === "csv" ? csv : sql;

  // Other headers or other columns: earlier choices no longer apply
  useEffect(() => setOverrides({}), [filePath, delimiter, table]);

  const mapping = useMemo(() => {
    if (!csv.data || !columns) return {};
    const result = matchColumns(csv.data.headers, columns);
    for (const [header, column] of Object.entries(overrides)) {
      if (column === null) delete result[header];
      else result[header] = column;
    }
    return result;
  }, [csv.data, columns, overrides]);

  const mapped = Object.values(mapping);
  const duplicate = mapped.find((column, i) => mapped.indexOf(column) !== i);
  const mappingProblem =
    mapped.length === 0
      ? { title: "Nothing would be imported", text: "Match at least one column." }
      : duplicate
        ? { title: `Two columns go into ${duplicate}`, text: "Skip one of them, or choose another." }
        : null;

  const pickFile = async () => {
    try {
      const path = await open({
        title: `Choose a ${format.toUpperCase()} file`,
        filters: [
          {
            name: format.toUpperCase(),
            extensions: format === "csv" ? ["csv", "tsv", "txt"] : ["sql", "gz"],
          },
        ],
      });
      if (path) setFilePath(path);
    } catch (err) {
      console.error("Couldn't open the file dialog", err);
      setError({ title: "Couldn't open the file dialog", reason: errorText(err) });
    }
  };

  // ── Import ──────────────────────────────────────────────────────

  const importTitle = `Importing into ${format === "csv" ? table : (database ?? target)}`;

  const handleImport = async () => {
    if (format === "sql") {
      if (!sql.data) return;
      const { statements, destroys } = sql.data;
      const confirmed = await confirmAction({
        title: `Import into ${database ?? target}?`,
        description:
          `${statements.toLocaleString()} ${statements === 1 ? "statement" : "statements"} will run on ${target}.` +
          (destroys.length > 0 ? ` The file first deletes ${destroys.join(", ")}, or their rows.` : ""),
        icon: Download,
        confirmLabel: "Import",
        destructive: destroys.length > 0,
      });
      if (!confirmed) return;
    }
    setError(null);
    try {
      const { result, summary: outcome } = await run(
        importTitle,
        (operationId) =>
          format === "csv"
            ? importCsv({
                poolId,
                database: schema,
                table,
                filePath,
                columnMapping: mapping,
                skipHeader: true,
                delimiter,
                onError: stopOnError ? "stop" : "skip",
                operationId,
              })
            : importSql({ poolId, database: schema, filePath, stopOnError, operationId }),
        (r) => summarizeImport(r, format === "csv" ? "row" : "statement", stopOnError),
      );
      setSummary(outcome);
      if (result.rolled_back) return;
    } catch (err) {
      setError({ title: "Import failed", reason: errorText(err) });
    }
    // Also after an error: part of the import may have reached the database
    notifyTableChanged({ poolId, database: schema, table: format === "csv" ? table : null });
    onComplete?.();
  };

  // ── Render ──────────────────────────────────────────────────────

  if (hidden) return null;
  if (running) {
    return (
      <TransferRunning
        kind="import"
        title={importTitle}
        progress={progress}
        cancelling={cancelling}
        cancelError={cancelError}
        onCancel={() => void cancel()}
        onHide={onHiddenChange && (() => onHiddenChange(true))}
      />
    );
  }
  if (summary) {
    return <TransferEnd summary={summary} onBack={() => setSummary(null)} onClose={onClose} />;
  }

  const fileProblem = !filePath
    ? "Choose a file"
    : preview.error
      ? "This file can't be read. Choose another one"
      : undefined;
  const tableProblem = format === "csv" && !table ? "Choose a table" : undefined;
  const tooEarly = () => {
    setChecked(true);
    requestAnimationFrame(() => showFirstError(root.current));
  };
  const next = () => {
    if (fileProblem || tableProblem) return tooEarly();
    if (!csv.data) return;
    setChecked(false);
    setStep("mapping");
  };
  const start = () => {
    if (format === "csv" ? mappingProblem : fileProblem) return tooEarly();
    if (format === "csv" ? columns && csv.data : sql.data) void handleImport();
  };

  const errorChoice = (
    <Field label={`If a ${format === "csv" ? "row" : "statement"} fails`}>
      {(control) => (
        <Select value={stopOnError ? "stop" : "skip"} onValueChange={(v) => setStopOnError(v === "stop")}>
          <SelectTrigger {...control} className="w-full text-[13px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="stop" icon={format === "csv" ? Undo2 : Ban}>
              {format === "csv" ? "Stop and undo the whole import" : "Stop at the first error"}
            </SelectItem>
            <SelectItem value="skip" icon={SkipForward}>
              Skip it and continue
            </SelectItem>
          </SelectContent>
        </Select>
      )}
    </Field>
  );
  const isMapping = step === "mapping";

  return (
    <DbDialog
      title="Import data"
      description={
        isMapping
          ? `Match the columns of ${filePath.split(/[\\/]/).pop()} with ${table}.`
          : `Into ${[database, connectionName].filter(Boolean).join(", on ") || "this database"}.`
      }
      icon={Download}
      onClose={onClose}
      size="lg"
      height={400}
      top={format === "csv" && <Stepper steps={["File", "Columns", "Import"]} current={isMapping ? 1 : 0} />}
      left={
        isMapping && (
          <Button
            variant="ghost"
            className="text-blue-ink hover:text-blue-ink"
            onClick={() => {
              setChecked(false);
              setStep("file");
            }}
          >
            <ArrowLeft />
            File
          </Button>
        )
      }
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          {format === "csv" && !isMapping ? (
            <Button onClick={next}>Next</Button>
          ) : (
            <Button onClick={start}>Import {format.toUpperCase()}</Button>
          )}
        </>
      }
    >
      <div ref={root}>
        <StepSlide step={isMapping ? 1 : 0} className="space-y-4">
          {error && <Notice title={error.title} raw={error.reason} />}
          {!isMapping && (
            <>
              <ChoiceTiles
                label="Format"
                value={format}
                options={FORMATS}
                onChange={(value) => {
                  if (value === format) return;
                  setFormat(value);
                  setFilePath("");
                  setError(null);
                  setChecked(false);
                }}
              />
              <div className="flex gap-3">
                <Field label="File" error={checked && fileProblem} className="flex-1">
                  {(control) => (
                    <PathInput {...control} value={filePath} readOnly onBrowse={() => void pickFile()} />
                  )}
                </Field>
                {format === "csv" && (
                  <Field label="Separator" className="w-36">
                    {(control) => (
                      <Select value={delimiter} onValueChange={setDelimiter}>
                        <SelectTrigger {...control} className="w-full text-[13px]">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {SEPARATORS.map(({ value, label, mark }) => (
                            <SelectItem key={value} value={value} icon={<Mark>{mark}</Mark>}>
                              {label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  </Field>
                )}
              </div>
              {format === "csv" &&
                (tablesError ? (
                  <Notice
                    title="Couldn't load tables"
                    action={
                      <Button size="sm" variant="outline" onClick={() => void loadTables()}>
                        Try again
                      </Button>
                    }
                  >
                    {tablesError}
                  </Notice>
                ) : (
                  <Field label="Into table" error={checked && tableProblem}>
                    {(control) => (
                      <Select value={table} onValueChange={setTable}>
                        <SelectTrigger {...control} className="w-full text-[13px]">
                          <SelectValue placeholder="Choose a table" />
                        </SelectTrigger>
                        <SelectContent>
                          {tables.map((t) => (
                            <SelectItem
                              key={t.name}
                              value={t.name}
                              icon={Table2}
                              aside={t.row_count == null ? undefined : `${t.row_count.toLocaleString()} rows`}
                            >
                              {t.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  </Field>
                ))}

              {preview.error ? (
                <Notice
                  title="Couldn't read the file"
                  action={
                    <Button size="sm" variant="outline" onClick={preview.retry}>
                      Try again
                    </Button>
                  }
                >
                  {preview.error}
                </Notice>
              ) : (
                filePath && !preview.data && <LoadingState compact label="Reading the file" />
              )}

              {format === "csv" && csv.data && <CsvPreviewTable preview={csv.data} />}

              {format === "sql" && sql.data && (
                <>
                  {sql.data.destroys.length > 0 && (
                    <Notice title="This file first deletes tables or their rows">
                      {sql.data.destroys.join(", ")}
                    </Notice>
                  )}
                  <p className="text-[13px] text-ink-2">
                    {sql.data.statements.toLocaleString()}{" "}
                    {sql.data.statements === 1 ? "statement" : "statements"} will run on {target}.
                  </p>
                  {errorChoice}
                </>
              )}
            </>
          )}

          {isMapping &&
            (structure.error ? (
              <Notice
                title={`Couldn't load the columns of ${table}`}
                action={
                  <Button size="sm" variant="outline" onClick={() => void structure.reload()}>
                    Try again
                  </Button>
                }
              >
                {structure.error}
              </Notice>
            ) : !columns || !csv.data ? (
              <div role="status" aria-label="Loading columns" className="space-y-3 rounded-2xl bg-well p-4">
                {[70, 85, 60, 78].map((width) => (
                  <Skeleton key={width} className="h-3 rounded-full" style={{ width: `${width}%` }} />
                ))}
              </div>
            ) : (
              <>
                <div className="rounded-2xl bg-well px-3 py-2">
                  <div className="flex gap-2.5 px-1 pb-1 text-[11px] font-medium text-muted-foreground">
                    <span className="w-[calc(33%+24px)]">In the file</span>
                    <span>In {table}</span>
                  </div>
                  {csv.data.headers.map((header, i) => (
                    <div key={i} className="flex items-center gap-2.5 px-1 py-1">
                      <span className="w-1/3 truncate text-[13px] font-medium" title={header}>
                        {header}
                      </span>
                      <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" />
                      <Select
                        value={mapping[header] ?? SKIP}
                        onValueChange={(v) =>
                          setOverrides((prev) => ({ ...prev, [header]: v === SKIP ? null : v }))
                        }
                      >
                        <SelectTrigger
                          size="sm"
                          aria-label={`Column for ${header}`}
                          aria-invalid={
                            (checked &&
                              (mapped.length === 0 ? i === 0 : !!duplicate && mapping[header] === duplicate)) ||
                            undefined
                          }
                          className="min-w-0 flex-1 text-[13px]"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={SKIP} icon={Ban}>
                            Skip this column
                          </SelectItem>
                          <SelectSeparator />
                          {columns.map((col) => (
                            <SelectItem key={col.name} value={col.name} aside={col.data_type}>
                              {col.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  ))}
                </div>
                <NoticeSlot>
                  {mappingProblem && (
                    <Notice tone="warning" title={mappingProblem.title}>
                      {mappingProblem.text}
                    </Notice>
                  )}
                </NoticeSlot>
                {errorChoice}
              </>
            ))}
        </StepSlide>
      </div>
    </DbDialog>
  );
}

function CsvPreviewTable({ preview }: { preview: CsvPreview }) {
  return (
    <div className="motion-page rounded-2xl bg-well px-3 py-2">
      <p className="flex justify-between px-1 pb-1 text-[11px] font-medium text-muted-foreground">
        <span>Preview</span>
        <span className="tabular-nums">{preview.total_rows.toLocaleString()} rows</span>
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr>
              {preview.headers.map((header, i) => (
                <th key={i} className="px-1 py-1 text-left font-medium whitespace-nowrap text-ink-2">
                  {header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {preview.rows.map((row, i) => (
              <tr key={i}>
                {row.map((cell, j) => (
                  <td key={j} className="max-w-[150px] truncate px-1 py-1">
                    <CellValue value={cell} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
