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
import { Textarea } from "@/components/ui/textarea";
import { ErrorState, LoadingState } from "@/components/ui/view-state";
import { useDbSchema } from "@/hooks/useDbSchema";
import { useDbTransfer } from "@/hooks/useDbTransfer";
import { exportRows, exportSql } from "@/lib/dbApi";
import { errorText } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { DbDialog } from "../DbDialog";
import {
  summarizeExport,
  TransferError,
  TransferProgress,
  TransferResult,
  type TransferSummary,
} from "./TransferProgress";

type ExportFormat = "csv" | "json" | "sql";

interface ExportModalProps {
  poolId: string;
  database?: string;
  onClose: () => void;
  /** Export all rows of this query, as CSV or JSON */
  initialQuery?: string;
}

const FORMATS = [
  { value: "csv", label: "CSV", icon: FileSpreadsheet },
  { value: "json", label: "JSON", icon: FileJson },
  { value: "sql", label: "SQL", icon: FileCode },
] as const;

export function ExportModal({ poolId, database, onClose, initialQuery }: ExportModalProps) {
  const { running, cancelling, progress, run, cancel } = useDbTransfer("the running database export");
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
      const result = await run((operationId) =>
        format === "sql"
          ? exportSql({ ...target, tables: selectedTables, withData, compress, operationId })
          : exportRows({
              ...target,
              source:
                mode === "query" ? { type: "query", sql: query } : { type: "table", table },
              format,
              operationId,
            }),
      );
      setSummary(summarizeExport(result));
    } catch (err) {
      setError(errorText(err));
    }
  };

  const tablesPlaceholder =
    tablesState === "loading" ? (
      <LoadingState compact label="Loading tables..." />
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

  return (
    <DbDialog
      title={`Export data${database ? ` from ${database}` : ""}`}
      icon={<Download className="h-4 w-4 text-primary" />}
      busy={running}
      onClose={onClose}
      footer={
        summary ? (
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
            {cancelling ? "Cancelling..." : "Cancel export"}
          </Button>
        ) : (
          <>
            <Button variant="ghost" size="sm" onClick={onClose} className="h-8 text-xs">
              Cancel
            </Button>
            <Button
              size="sm"
              onClick={() => void handleExport()}
              disabled={!ready}
              className="h-8 gap-1.5 text-xs"
            >
              <Download className="h-3 w-3" />
              Export...
            </Button>
          </>
        )
      }
    >
      {summary ? (
        <TransferResult summary={summary} />
      ) : running ? (
        <TransferProgress label="Exporting..." progress={progress} cancelling={cancelling} />
      ) : (
        <>
          {error && <TransferError title="Export failed" error={error} />}
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-muted-foreground">Format</p>
            <div className="flex gap-2">
              {FORMATS.filter(({ value }) => !initialQuery || value !== "sql").map(
                ({ value, label, icon: Icon }) => (
                  <button
                    key={value}
                    aria-pressed={format === value}
                    onClick={() => setFormat(value)}
                    className={cn(
                      "flex flex-1 items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs transition-colors",
                      format === value
                        ? "border-primary/50 bg-primary/10 text-primary"
                        : "border-border hover:bg-muted",
                    )}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {label}
                  </button>
                ),
              )}
            </div>
          </div>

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
                      className="text-xs text-primary hover:underline"
                    >
                      {allSelected ? "Select none" : "Select all"}
                    </button>
                  )}
                </div>
                <div className="max-h-48 overflow-y-auto rounded-lg border border-border bg-muted/40">
                  {tablesPlaceholder ??
                    tables.map((t) => (
                      <label
                        key={t.name}
                        className="flex cursor-pointer items-center gap-2 px-3 py-1.5 hover:bg-muted"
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
                        <span className="text-xs">{t.name}</span>
                        <span className="ml-auto text-[10px] text-muted-foreground">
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
                  <span className="text-xs">Include data</span>
                </label>
                <label className="flex items-center gap-2">
                  <Checkbox
                    checked={compress}
                    onCheckedChange={(v) => setCompress(v === true)}
                  />
                  <span className="flex items-center gap-1 text-xs">
                    <Archive className="h-3 w-3" />
                    Compress (.gz)
                  </span>
                </label>
              </div>
            </>
          ) : (
            <>
              <div className="space-y-1.5">
                <p className="text-xs font-medium text-muted-foreground">Source</p>
                <Select value={mode} onValueChange={(v) => setMode(v as "query" | "table")}>
                  <SelectTrigger aria-label="Source" className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="table">Table</SelectItem>
                    <SelectItem value="query">Query</SelectItem>
                  </SelectContent>
                </Select>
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
                    className="max-h-48 min-h-24 font-mono text-xs"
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
                      <SelectTrigger aria-label="Table" className="h-8 text-xs">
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
