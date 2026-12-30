import { useCallback, useEffect, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { Archive, Download, FileCode, FileJson, FileSpreadsheet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Segmented } from "@/components/ui/segmented";
import { Textarea } from "@/components/ui/textarea";
import { ErrorState, LoadingState } from "@/components/ui/view-state";
import { useDbSchema } from "@/hooks/useDbSchema";
import { exportRows, exportSql } from "@/lib/dbApi";
import { errorText } from "@/lib/errors";
import { DbDialog } from "../DbDialog";
import { FormatPicker } from "./FormatPicker";
import {
  summarizeExport,
  TransferError,
  TransferProgress,
  TransferResult,
  type TransferSummary,
} from "./TransferProgress";
import { useTrackedTransfer, type TransferVisibility } from "./useTrackedTransfer";

type ExportFormat = "csv" | "json" | "sql";

interface ExportModalProps extends TransferVisibility {
  poolId: string;
  database?: string;
  /** Export all rows of this query, as CSV or JSON */
  initialQuery?: string;
}

const FORMATS = [
  { value: "csv", label: "CSV", icon: FileSpreadsheet },
  { value: "json", label: "JSON", icon: FileJson },
  { value: "sql", label: "SQL", icon: FileCode },
] as const;

export function ExportModal({
  poolId,
  database,
  onClose,
  initialQuery,
  hidden,
  onHiddenChange,
}: ExportModalProps) {
  const { running, cancelling, progress, run, cancel } = useTrackedTransfer(
    "export",
    "the running database export",
    { hidden, onHiddenChange, onClose },
  );
  const { tables, listTables } = useDbSchema();
  const [tablesState, setTablesState] = useState<"loading" | "ready" | { error: string }>(
    "loading",
  );

  const [format, setFormat] = useState<ExportFormat>("csv");
  const [mode, setMode] = useState<"query" | "table">(initialQuery ? "query" : "table");
  const [query, setQuery] = useState(initialQuery ?? "");
  const [table, setTable] = useState("");
  const [selectedTables, setSelectedTables] = useState<string[]>([]);
  const [withData, setWithData] = useState(true);
  const [compress, setCompress] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<TransferSummary | null>(null);

  const loadTables = useCallback(async () => {
    setTablesState("loading");
    try {
      await listTables(poolId, database);
      setTablesState("ready");
    } catch (err) {
      setTablesState({ error: errorText(err) });
    }
  }, [poolId, database, listTables]);
  useEffect(() => {
    void loadTables();
  }, [loadTables]);

  const ready =
    format === "sql"
      ? selectedTables.length > 0
      : mode === "query"
        ? query.trim() !== ""
        : table !== "";
  const allSelected = tables.length > 0 && selectedTables.length === tables.length;
  const missing = ready
    ? null
    : format === "sql"
      ? "Choose at least one table."
      : mode === "query"
        ? "Write a query."
        : "Choose a table.";
  const exportTitle =
    format !== "sql" && mode === "table"
      ? `Exporting ${table}`
      : `Exporting${format === "sql" && database ? ` ${database}` : " the query result"}`;

  const handleExport = async () => {
    setError(null);
    const extension = format === "sql" && compress ? "sql.gz" : format;
    const subject =
      format === "sql"
        ? selectedTables.length === 1
          ? selectedTables[0]
          : (database ?? "export")
        : mode === "table"
          ? table
          : "query_result";
    try {
      const outputPath = await save({
        title: "Export data",
        defaultPath: `${subject.replace(/[\\/:]/g, "_")}.${extension}`,
        filters: [
          { name: format.toUpperCase(), extensions: [extension === "sql.gz" ? "gz" : extension] },
        ],
      });
      if (!outputPath) return;

      const target = { poolId, database: database ?? null, outputPath };
      const { summary: outcome } = await run(
        exportTitle,
        (operationId) =>
          format === "sql"
            ? exportSql({ ...target, tables: selectedTables, withData, compress, operationId })
            : exportRows({
                ...target,
                source:
                  mode === "query" ? { type: "query", sql: query } : { type: "table", table },
                format,
                operationId,
              }),
        summarizeExport,
      );
      setSummary(outcome);
    } catch (err) {
      setError(errorText(err));
    }
  };

  const tablesPlaceholder =
    tablesState === "loading" ? (
      <LoadingState compact label="Loading tables" />
    ) : tablesState !== "ready" ? (
      <ErrorState
        compact
        title="Couldn't load tables"
        error={tablesState.error}
        onRetry={() => void loadTables()}
      />
    ) : tables.length === 0 ? (
      <p className="p-3 text-center text-xs text-muted-foreground">There are no tables here.</p>
    ) : null;

  if (hidden) return null;
  const hide = running && onHiddenChange ? () => onHiddenChange(true) : undefined;
  return (
    <DbDialog
      title={`Export data${database ? ` from ${database}` : ""}`}
      icon={<Download className="size-5 text-primary" />}
      busy={running && !hide}
      onClose={hide ?? onClose}
      footer={
        summary ? (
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
              {cancelling ? "Stopping" : "Cancel export"}
            </Button>
            {hide && (
              <Button variant="outline" size="sm" onClick={hide}>
                Hide
              </Button>
            )}
          </>
        ) : (
          <>
            {missing && <span className="mr-auto text-xs text-muted-foreground">{missing}</span>}
            <Button variant="ghost" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button size="sm" onClick={() => void handleExport()} disabled={!ready}>
              <Download />
              Export...
            </Button>
          </>
        )
      }
    >
      {summary ? (
        <TransferResult summary={summary} />
      ) : running ? (
        <TransferProgress
          label={exportTitle}
          progress={progress}
          cancelling={cancelling}
          canHide={!!hide}
        />
      ) : (
        <>
          {error && <TransferError title="Export failed" error={error} />}
          <FormatPicker
            value={format}
            options={FORMATS.filter(({ value }) => !initialQuery || value !== "sql")}
            onChange={setFormat}
          />

          {format === "sql" ? (
            <>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-medium text-muted-foreground">
                    Tables ({selectedTables.length} selected)
                  </p>
                  {tables.length > 0 && (
                    <button
                      onClick={() => setSelectedTables(allSelected ? [] : tables.map((t) => t.name))}
                      className="text-xs font-semibold text-blue-ink hover:underline"
                    >
                      {allSelected ? "Select none" : "Select all"}
                    </button>
                  )}
                </div>
                <div className="max-h-48 overflow-y-auto rounded-2xl bg-well p-1.5">
                  {tablesPlaceholder ??
                    tables.map((t) => (
                      <label
                        key={t.name}
                        className="flex cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-1.5 transition-colors hover:bg-track"
                      >
                        <Checkbox
                          checked={selectedTables.includes(t.name)}
                          onCheckedChange={(checked) =>
                            setSelectedTables((prev) =>
                              checked === true
                                ? [...prev, t.name]
                                : prev.filter((name) => name !== t.name),
                            )
                          }
                        />
                        <span className="truncate text-[13px]">{t.name}</span>
                        <span className="ml-auto text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                          {t.row_count != null && `${t.row_count.toLocaleString()} rows`}
                        </span>
                      </label>
                    ))}
                </div>
              </div>
              <div className="flex gap-4">
                <label className="flex items-center gap-2">
                  <Checkbox
                    checked={withData}
                    onCheckedChange={(v) => setWithData(v === true)}
                  />
                  <span className="text-[13px]">Include data</span>
                </label>
                <label className="flex items-center gap-2">
                  <Checkbox
                    checked={compress}
                    onCheckedChange={(v) => setCompress(v === true)}
                  />
                  <span className="flex items-center gap-1.5 text-[13px]">
                    <Archive className="size-3.5" />
                    Compress (.gz)
                  </span>
                </label>
              </div>
            </>
          ) : (
            <>
              <div className="space-y-1.5">
                <p className="text-xs font-medium text-muted-foreground">Source</p>
                <Segmented
                  label="Source"
                  value={mode}
                  onChange={setMode}
                  options={[
                    { value: "table", label: "Table" },
                    { value: "query", label: "Query" },
                  ]}
                />
              </div>
              {mode === "query" ? (
                <div className="space-y-1.5">
                  <label
                    htmlFor="export-query"
                    className="text-xs font-medium text-muted-foreground"
                  >
                    SQL query
                  </label>
                  <Textarea
                    id="export-query"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    className="max-h-48 min-h-24 font-mono text-xs md:text-xs"
                    placeholder="SELECT * FROM users WHERE active = 1"
                  />
                  <p className="text-xs text-muted-foreground">
                    The query runs again and all its rows are exported.
                  </p>
                </div>
              ) : (
                (tablesPlaceholder ?? (
                  <div className="space-y-1.5">
                    <p className="text-xs font-medium text-muted-foreground">Table</p>
                    <Select value={table} onValueChange={setTable}>
                      <SelectTrigger aria-label="Table" className="w-full text-[13px]">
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
                  </div>
                ))
              )}
            </>
          )}
        </>
      )}
    </DbDialog>
  );
}
