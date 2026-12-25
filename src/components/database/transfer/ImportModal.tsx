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
import { useDbSchema, type ColumnInfo } from "@/hooks/useDbSchema";
import { useDbTransfer } from "@/hooks/useDbTransfer";
import { notifyTableChanged } from "@/hooks/useTableData";
import { useTableStructure } from "@/hooks/useTableStructure";
import { confirmAction } from "@/lib/confirm";
import {
  importCsv,
  importSql,
  previewCsv,
  previewSql,
  type CsvPreview,
  type SqlPreview,
} from "@/lib/dbApi";
import { errorText, toastError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useDbStore } from "@/stores/dbStore";
import { CellValue } from "../CellValue";
import { DbDialog } from "../DbDialog";
import {
  summarizeImport,
  TransferError,
  TransferProgress,
  TransferResult,
  type TransferSummary,
} from "./TransferProgress";

type ImportFormat = "csv" | "sql";

interface ImportModalProps {
  poolId: string;
  database?: string;
  onClose: () => void;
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

/** CSV header to the table column with the same name. Only columns that exist. */
function matchColumns(headers: string[], columns: ColumnInfo[]): Record<string, string> {
  const mapping: Record<string, string> = {};
  for (const header of headers) {
    const wanted = header.trim().toLowerCase();
    const match = columns.find((c) => c.name.toLowerCase() === wanted);
    if (match && !Object.values(mapping).includes(match.name)) mapping[header] = match.name;
  }
  return mapping;
}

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

export function ImportModal({ poolId, database, onClose, onComplete }: ImportModalProps) {
  const schema = database ?? null;
  const connectionName = useDbStore((s) => s.connections.find((c) => c.id === poolId)?.name);
  const target = [connectionName, database].filter(Boolean).join(" / ") || "this database";
  const { running, cancelling, progress, run, cancel } = useDbTransfer(
    `the running import into ${target}`,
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
      const result = await run((operationId) =>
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
      );
      setSummary(summarizeImport(result, format === "csv" ? "row" : "statement", stopOnError));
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
        <SelectTrigger aria-label="When something fails" className="h-8 w-full text-xs">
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

  const footer = summary ? (
    <Button size="sm" className="h-8 text-xs" onClick={onClose}>
      Close
    </Button>
  ) : running ? (
    <Button
      variant="outline"
      size="sm"
      className="h-8 text-xs"
      onClick={() => void cancel()}
      disabled={cancelling}
    >
      {cancelling ? "Cancelling..." : "Cancel import"}
    </Button>
  ) : (
    <>
      {step === "mapping" && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setStep("file")}
          className="mr-auto h-8 gap-1 text-xs"
        >
          <ArrowLeft className="h-3 w-3" />
          Back
        </Button>
      )}
      <Button variant="ghost" size="sm" onClick={onClose} className="h-8 text-xs">
        Cancel
      </Button>
      {format === "csv" && step === "file" ? (
        <Button
          size="sm"
          onClick={() => setStep("mapping")}
          disabled={!csv.data || !table}
          className="h-8 gap-1 text-xs"
        >
          Next
          <ArrowRight className="h-3 w-3" />
        </Button>
      ) : (
        <Button
          size="sm"
          onClick={() => void handleImport()}
          disabled={format === "csv" ? !csv.data || mappingProblem !== null : !sql.data}
          className="h-8 gap-1.5 text-xs"
        >
          <Upload className="h-3 w-3" />
          Import {format.toUpperCase()}
        </Button>
      )}
    </>
  );

  return (
    <DbDialog
      title={step === "mapping" ? `Match columns of ${table}` : `Import data into ${target}`}
      icon={<Upload className="h-4 w-4 text-green-500" />}
      busy={running}
      onClose={onClose}
      className="sm:max-w-xl"
      footer={footer}
    >
      {summary ? (
        <TransferResult summary={summary} />
      ) : running ? (
        <TransferProgress label="Importing..." progress={progress} cancelling={cancelling} />
      ) : (
        <>
          {error && <TransferError title="Import failed" error={error} />}

          {step === "file" && (
            <>
              <div className="space-y-1.5">
                <p className="text-xs font-medium text-muted-foreground">Format</p>
                <div className="flex gap-2">
                  {FORMATS.map(({ value, label, icon: Icon }) => (
                    <button
                      key={value}
                      aria-pressed={format === value}
                      onClick={() => {
                        if (value === format) return;
                        setFormat(value);
                        setFilePath("");
                        setError(null);
                      }}
                      className={cn(
                        "flex flex-1 items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs transition-colors",
                        format === value
                          ? "border-green-500/50 bg-green-500/10 text-green-500"
                          : "border-border hover:bg-muted",
                      )}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <p className="text-xs font-medium text-muted-foreground">File</p>
                <div className="flex gap-2">
                  <Input
                    aria-label="File"
                    value={filePath}
                    readOnly
                    placeholder="No file chosen"
                    className="h-8 flex-1 text-xs"
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void pickFile()}
                    className="h-8 text-xs"
                  >
                    Browse...
                  </Button>
                </div>
              </div>

              {format === "csv" && (
                <div className="flex gap-3">
                  <div className="space-y-1.5">
                    <p className="text-xs font-medium text-muted-foreground">Delimiter</p>
                    <Select value={delimiter} onValueChange={setDelimiter}>
                      <SelectTrigger aria-label="Delimiter" className="h-8 w-36 text-xs">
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
                      <p role="alert" className="text-xs text-destructive">
                        Couldn't load tables: {tablesError}{" "}
                        <button className="underline" onClick={() => void loadTables()}>
                          Retry
                        </button>
                      </p>
                    ) : (
                      <Select value={table} onValueChange={setTable}>
                        <SelectTrigger aria-label="Into table" className="h-8 w-full text-xs">
                          <SelectValue placeholder="Choose table..." />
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
                filePath && !preview.data && <LoadingState compact label="Reading the file..." />
              )}

              {format === "csv" && csv.data && <CsvPreviewTable preview={csv.data} />}

              {format === "sql" && sql.data && (
                <>
                  <p className="text-xs text-muted-foreground">
                    {sql.data.statements.toLocaleString()} statements will run on{" "}
                    <strong className="text-foreground">{target}</strong>.
                  </p>
                  {sql.data.destroys.length > 0 && (
                    <div className="flex gap-2 rounded-lg bg-destructive/10 px-3 py-2 text-xs">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" />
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
              <LoadingState compact label="Loading columns..." />
            ) : (
              <>
                <div className="space-y-1">
                  {csv.data.headers.map((header, i) => (
                    <div
                      key={i}
                      className="flex items-center gap-2 rounded-lg bg-muted/60 px-3 py-2"
                    >
                      <span className="w-1/3 truncate text-xs font-medium" title={header}>
                        {header}
                      </span>
                      <ArrowRight className="h-3 w-3 shrink-0 text-muted-foreground" />
                      <Select
                        value={mapping[header] ?? SKIP}
                        onValueChange={(v) =>
                          setOverrides((prev) => ({ ...prev, [header]: v === SKIP ? null : v }))
                        }
                      >
                        <SelectTrigger
                          aria-label={`Column for ${header}`}
                          className="h-7 flex-1 text-xs"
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
                  <p className="text-xs text-muted-foreground">{mappingProblem}</p>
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
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-border bg-muted/60">
              {preview.headers.map((header, i) => (
                <th key={i} className="px-2 py-1 text-left font-medium">
                  {header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {preview.rows.map((row, i) => (
              <tr key={i} className="border-b border-border last:border-0">
                {row.map((cell, j) => (
                  <td key={j} className="max-w-[150px] truncate px-2 py-1 text-muted-foreground">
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
