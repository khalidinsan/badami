import { useCallback, useEffect, useMemo, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  FileCode,
  FileSpreadsheet,
  Upload,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ErrorState, LoadingState } from "@/components/ui/view-state";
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
import { errorText, toastError } from "@/lib/errors";
import { useDbStore } from "@/stores/dbStore";
import { CellValue } from "../CellValue";
import { DbDialog } from "../DbDialog";
import { Stepper } from "../schema/Stepper";
import { FormatPicker } from "./FormatPicker";
import {
  summarizeImport,
  TransferError,
  TransferProgress,
  TransferResult,
  type TransferSummary,
} from "./TransferProgress";
import { useTrackedTransfer, type TransferVisibility } from "./useTrackedTransfer";

type ImportFormat = "csv" | "sql";

interface ImportModalProps extends TransferVisibility {
  poolId: string;
  database?: string;
  onComplete?: () => void;
}

const FORMATS = [
  { value: "csv", label: "CSV", icon: FileSpreadsheet },
  { value: "sql", label: "SQL", icon: FileCode },
] as const;

const DELIMITERS = [
  { value: ",", label: "Comma (,)" },
  { value: "\t", label: "Tab" },
  { value: ";", label: "Semicolon (;)" },
  { value: "|", label: "Pipe (|)" },
];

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
  const { running, cancelling, progress, run, cancel } = useTrackedTransfer(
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
  const [error, setError] = useState<string | null>(null);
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
      ? "Match at least one column."
      : duplicate
        ? `Two CSV columns go into ${duplicate}. Skip one of them.`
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
      toastError("Couldn't open the file dialog", err);
    }
  };

  // ── Import ──────────────────────────────────────────────────────

  const importTitle = `Importing into ${format === "csv" ? table : (database ?? target)}`;

  const handleImport = async () => {
    if (format === "sql") {
      if (!sql.data) return;
      const { statements, destroys } = sql.data;
      const confirmed = await confirmAction({
        title: `Import into ${target}?`,
        description:
          `${statements.toLocaleString()} statements will run on ${target}.` +
          (destroys.length > 0
            ? `\n\nThe file deletes these tables or their rows first: ${destroys.join(", ")}.`
            : ""),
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
      setError(errorText(err));
    }
    // Also after an error: part of the import may have reached the database
    notifyTableChanged({ poolId, database: schema, table: format === "csv" ? table : null });
    onComplete?.();
  };

  // ── Render ──────────────────────────────────────────────────────

  const errorChoice = (
    <div className="space-y-1.5">
      <p className="text-xs font-medium text-muted-foreground">
        If a {format === "csv" ? "row" : "statement"} fails
      </p>
      <Select
        value={stopOnError ? "stop" : "skip"}
        onValueChange={(v) => setStopOnError(v === "stop")}
      >
        <SelectTrigger aria-label="When something fails" className="w-full text-[13px]">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="stop">
            {format === "csv" ? "Stop and undo the whole import" : "Stop at the first error"}
          </SelectItem>
          <SelectItem value="skip">Skip it and continue</SelectItem>
        </SelectContent>
      </Select>
    </div>
  );

  if (hidden) return null;
  const hide = running && onHiddenChange ? () => onHiddenChange(true) : undefined;
  const missing =
    step === "mapping" || preview.error
      ? null
      : !filePath
        ? "Choose a file."
        : format === "csv" && !table
          ? "Choose a table."
          : null;

  const footer = summary ? (
    <>
      {summary.tone !== "success" && (
        <Button variant="ghost" size="sm" onClick={() => setSummary(null)}>
          Back to the form
        </Button>
      )}
      <Button size="sm" onClick={onClose}>
        Close
      </Button>
    </>
  ) : running ? (
    <>
      <Button
        variant="destructive"
        size="sm"
        onClick={() => void cancel()}
        loading={cancelling}
      >
        {cancelling ? "Stopping" : "Cancel import"}
      </Button>
      {hide && (
        <Button variant="outline" size="sm" onClick={hide}>
          Hide
        </Button>
      )}
    </>
  ) : (
    <>
      {step === "mapping" && (
        <Button variant="ghost" size="sm" onClick={() => setStep("file")} className="mr-auto">
          <ArrowLeft />
          Back
        </Button>
      )}
      {missing && <span className="mr-auto text-xs text-muted-foreground">{missing}</span>}
      <Button variant="ghost" size="sm" onClick={onClose}>
        Cancel
      </Button>
      {format === "csv" && step === "file" ? (
        <Button size="sm" onClick={() => setStep("mapping")} disabled={!csv.data || !table}>
          Next
          <ArrowRight />
        </Button>
      ) : (
        <Button
          size="sm"
          onClick={() => void handleImport()}
          disabled={format === "csv" ? !csv.data || mappingProblem !== null : !sql.data}
        >
          <Upload />
          Import {format.toUpperCase()}
        </Button>
      )}
    </>
  );

  return (
    <DbDialog
      title={step === "mapping" ? `Match columns of ${table}` : `Import data into ${target}`}
      icon={<Upload className="size-5 text-primary" />}
      busy={running && !hide}
      onClose={hide ?? onClose}
      className="sm:max-w-xl"
      footer={footer}
    >
      {format === "csv" && !summary && (
        <Stepper
          steps={["File", "Columns", "Import"]}
          current={running ? 2 : step === "mapping" ? 1 : 0}
        />
      )}
      {summary ? (
        <TransferResult summary={summary} />
      ) : running ? (
        <TransferProgress
          label={importTitle}
          progress={progress}
          cancelling={cancelling}
          canHide={!!hide}
        />
      ) : (
        <>
          {error && <TransferError title="Import failed" error={error} />}

          {step === "file" && (
            <>
              <FormatPicker
                value={format}
                options={FORMATS}
                onChange={(value) => {
                  if (value === format) return;
                  setFormat(value);
                  setFilePath("");
                  setError(null);
                }}
              />

              <div className="space-y-1.5">
                <p className="text-xs font-medium text-muted-foreground">File</p>
                <div className="flex gap-2">
                  <Input
                    aria-label="File"
                    value={filePath}
                    readOnly
                    placeholder="No file chosen"
                    className="flex-1 text-[13px] md:text-[13px]"
                  />
                  <Button variant="secondary" onClick={() => void pickFile()}>
                    Browse...
                  </Button>
                </div>
              </div>

              {format === "csv" && (
                <div className="flex gap-3">
                  <div className="space-y-1.5">
                    <p className="text-xs font-medium text-muted-foreground">Delimiter</p>
                    <Select value={delimiter} onValueChange={setDelimiter}>
                      <SelectTrigger aria-label="Delimiter" className="w-40 text-[13px]">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {DELIMITERS.map(({ value, label }) => (
                          <SelectItem key={value} value={value}>
                            {label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <p className="text-xs font-medium text-muted-foreground">Into table</p>
                    {tablesError ? (
                      <p role="alert" className="text-xs text-danger-ink">
                        Couldn't load tables: {tablesError}{" "}
                        <button
                          className="font-semibold underline"
                          onClick={() => void loadTables()}
                        >
                          Retry
                        </button>
                      </p>
                    ) : (
                      <Select value={table} onValueChange={setTable}>
                        <SelectTrigger aria-label="Into table" className="w-full text-[13px]">
                          <SelectValue placeholder="Choose a table" />
                        </SelectTrigger>
                        <SelectContent>
                          {tables.map((t) => (
                            <SelectItem key={t.name} value={t.name}>
                              {t.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  </div>
                </div>
              )}

              {preview.error ? (
                <ErrorState
                  compact
                  title="Couldn't read the file"
                  error={preview.error}
                  onRetry={preview.retry}
                />
              ) : (
                filePath && !preview.data && <LoadingState compact label="Reading the file" />
              )}

              {format === "csv" && csv.data && <CsvPreviewTable preview={csv.data} />}

              {format === "sql" && sql.data && (
                <>
                  <p className="text-[13px] text-ink-2">
                    {sql.data.statements.toLocaleString()} statements will run on{" "}
                    <strong className="text-foreground">{target}</strong>.
                  </p>
                  {sql.data.destroys.length > 0 && (
                    <div className="flex gap-2.5 rounded-2xl bg-danger-soft px-4 py-3 text-[13px] text-danger-ink">
                      <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                      <p className="min-w-0 break-words">
                        This file deletes these tables or their rows before it adds its own data:{" "}
                        <strong>{sql.data.destroys.join(", ")}</strong>
                      </p>
                    </div>
                  )}
                  {errorChoice}
                </>
              )}
            </>
          )}

          {step === "mapping" &&
            (structure.error ? (
              <ErrorState
                compact
                title={`Couldn't load the columns of ${table}`}
                error={structure.error}
                onRetry={() => void structure.reload()}
              />
            ) : !columns || !csv.data ? (
              <LoadingState compact label="Loading columns" />
            ) : (
              <>
                <div className="space-y-0.5 rounded-2xl bg-well p-2">
                  {csv.data.headers.map((header, i) => (
                    <div
                      key={i}
                      className="flex items-center gap-2.5 px-2 py-1"
                    >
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
                          className="min-w-0 flex-1 text-[13px]"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={SKIP}>
                            <span className="text-muted-foreground">Skip</span>
                          </SelectItem>
                          {columns.map((col) => (
                            <SelectItem key={col.name} value={col.name}>
                              {col.name}{" "}
                              <span className="text-muted-foreground">({col.data_type})</span>
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  ))}
                </div>
                {mappingProblem && (
                  <p role="status" className="text-[13px] text-warning-ink">
                    {mappingProblem}
                  </p>
                )}
                {errorChoice}
              </>
            ))}
        </>
      )}
    </DbDialog>
  );
}

function CsvPreviewTable({ preview }: { preview: CsvPreview }) {
  return (
    <div className="space-y-1.5">
      <p className="text-xs font-medium text-muted-foreground">
        Preview ({preview.total_rows.toLocaleString()} rows in total)
      </p>
      <div className="overflow-x-auto rounded-2xl bg-well px-2 py-1">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-border">
              {preview.headers.map((header, i) => (
                <th key={i} className="px-2 py-1.5 text-left font-medium whitespace-nowrap text-ink-2">
                  {header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {preview.rows.map((row, i) => (
              <tr key={i} className="border-b border-border last:border-0">
                {row.map((cell, j) => (
                  <td key={j} className="max-w-[150px] truncate px-2 py-1.5">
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
