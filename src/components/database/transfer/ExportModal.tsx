import { useCallback, useEffect, useRef, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { Braces, CodeXml, FileCode, FileSpreadsheet, Info, Table2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field } from "@/components/ui/field";
import { showFirstError } from "@/components/ui/motion";
import { Notice } from "@/components/ui/notice";
import { Segmented } from "@/components/ui/segmented";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { LoadingState } from "@/components/ui/view-state";
import { useDbSchema } from "@/hooks/useDbSchema";
import { exportRows, exportSql } from "@/lib/dbApi";
import { errorText } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useDbStore } from "@/stores/dbStore";
import { ChoiceTiles } from "../ChoiceTiles";
import { DbDialog } from "../DbDialog";
import { summarizeExport, TransferEnd, TransferRunning, type TransferSummary } from "./TransferProgress";
import { useTrackedTransfer, type TransferVisibility } from "./useTrackedTransfer";

type ExportFormat = "csv" | "json" | "sql";

interface ExportModalProps extends TransferVisibility {
  poolId: string;
  database?: string;
  /** Export all rows of this query, as CSV or JSON */
  initialQuery?: string;
  initialFormat?: "csv" | "json";
}

const FORMATS = [
  { value: "csv", label: "CSV", sub: "For a spreadsheet", lead: <FileSpreadsheet className="size-5" /> },
  { value: "json", label: "JSON", sub: "For code", lead: <Braces className="size-5" /> },
  { value: "sql", label: "SQL", sub: "To import again", lead: <FileCode className="size-5" /> },
] satisfies { value: ExportFormat; label: string; sub: string; lead: React.ReactNode }[];

export function ExportModal({
  poolId,
  database,
  onClose,
  initialQuery,
  initialFormat = "csv",
  hidden,
  onHiddenChange,
}: ExportModalProps) {
  const { running, cancelling, cancelError, progress, run, cancel } = useTrackedTransfer(
    "export",
    "the running database export",
    { hidden, onHiddenChange, onClose },
  );
  const { tables, listTables } = useDbSchema();
  const [tablesState, setTablesState] = useState<"loading" | "ready" | { error: string }>(
    "loading",
  );

  const [format, setFormat] = useState<ExportFormat>(initialFormat);
  const [mode, setMode] = useState<"query" | "table">(initialQuery ? "query" : "table");
  const [query, setQuery] = useState(initialQuery ?? "");
  const [table, setTable] = useState("");
  const [selectedTables, setSelectedTables] = useState<string[]>([]);
  const [withData, setWithData] = useState(true);
  const [compress, setCompress] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Export was pressed too early */
  const [checked, setChecked] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const connection = useDbStore((s) => s.connections.find((c) => c.id === poolId)?.name);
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
  const exportTitle =
    format !== "sql" && mode === "table"
      ? `Exporting ${table}`
      : `Exporting${format === "sql" && database ? ` ${database}` : " the query result"}`;

  const handleExport = async () => {
    if (!ready) {
      setChecked(true);
      requestAnimationFrame(() => showFirstError(root.current));
      return;
    }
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

  if (hidden) return null;
  if (running) {
    return (
      <TransferRunning
        kind="export"
        title={exportTitle}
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

  const tablesPlaceholder =
    tablesState === "loading" ? (
      <LoadingState compact label="Loading tables" />
    ) : tablesState !== "ready" ? (
      <Notice
        title="Couldn't load tables"
        action={
          <Button size="sm" variant="outline" onClick={() => void loadTables()}>
            Try again
          </Button>
        }
      >
        {tablesState.error}
      </Notice>
    ) : tables.length === 0 ? (
      <Notice tone="blue" icon={Info} title="There are no tables here" />
    ) : null;
  const rows = (n: number | null | undefined) => (n == null ? undefined : `${n.toLocaleString()} rows`);

  return (
    <DbDialog
      title="Export data"
      description={
        initialQuery
          ? "Every row of the query, not only the ones shown."
          : `From ${[database, connection].filter(Boolean).join(", on ") || "this database"}.`
      }
      icon={Upload}
      onClose={onClose}
      size="lg"
      height={352}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => void handleExport()}>Export {format.toUpperCase()}</Button>
        </>
      }
    >
      <div ref={root} className="space-y-4">
        {error && <Notice title="Export failed" raw={error} />}
        <ChoiceTiles
          label="Format"
          value={format}
          options={FORMATS.filter(({ value }) => !initialQuery || value !== "sql")}
          onChange={(next) => {
            setFormat(next);
            setChecked(false);
          }}
        />

        {format === "sql" ? (
          <div key="sql" className="motion-page space-y-4">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <p className="font-medium text-ink-2">
                  Tables, {selectedTables.length} of {tables.length}
                </p>
                {tables.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedTables(allSelected ? [] : tables.map((t) => t.name))}
                    className="rounded font-semibold text-blue-ink outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {allSelected ? "Select none" : "Select all"}
                  </button>
                )}
              </div>
              {tablesPlaceholder ?? (
                <div
                  className={cn(
                    "max-h-36 overflow-y-auto rounded-2xl bg-well p-1.5",
                    checked && !ready && "ring-1 ring-destructive",
                  )}
                >
                  {tables.map((t, i) => (
                    <label
                      key={t.name}
                      className="flex cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-1.5 transition-colors hover:bg-track"
                    >
                      <Checkbox
                        aria-invalid={(checked && !ready && i === 0) || undefined}
                        checked={selectedTables.includes(t.name)}
                        onCheckedChange={(on) =>
                          setSelectedTables((prev) =>
                            on === true ? [...prev, t.name] : prev.filter((name) => name !== t.name),
                          )
                        }
                      />
                      <span className="truncate text-[13px]">{t.name}</span>
                      <span className="ml-auto text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                        {rows(t.row_count)}
                      </span>
                    </label>
                  ))}
                </div>
              )}
              {checked && !ready && (
                <p role="alert" className="text-xs text-danger-ink">
                  Choose at least one table
                </p>
              )}
            </div>
            <div className="flex gap-5 text-[13px]">
              <label className="flex items-center gap-2">
                <Checkbox checked={withData} onCheckedChange={(v) => setWithData(v === true)} />
                Include data
              </label>
              <label className="flex items-center gap-2">
                <Checkbox checked={compress} onCheckedChange={(v) => setCompress(v === true)} />
                Compress (.gz)
              </label>
            </div>
          </div>
        ) : (
          <div key="rows" className="motion-page space-y-4">
            <div>
              <p className="mb-1.5 text-xs font-medium text-ink-2">What to export</p>
              <Segmented
                label="What to export"
                value={mode}
                onChange={(next) => {
                  setMode(next);
                  setChecked(false);
                }}
                options={[
                  { value: "table", label: <><Table2 className="size-3.5" />A table</> },
                  { value: "query", label: <><CodeXml className="size-3.5" />A query</> },
                ]}
                className="bg-well shadow-none"
              />
            </div>
            {mode === "query" ? (
              <Field
                label="Query"
                error={checked && !ready && "Write a query"}
                hint="The query runs again and all its rows are exported."
              >
                {(control) => (
                  <Textarea
                    {...control}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    spellCheck={false}
                    className="dark max-h-40 min-h-20 border-transparent bg-console font-mono text-xs text-[#dce6ff] md:text-xs"
                    placeholder="SELECT * FROM users WHERE active = 1"
                  />
                )}
              </Field>
            ) : (
              (tablesPlaceholder ?? (
                <Field label="Table" error={checked && !ready && "Choose a table"}>
                  {(control) => (
                    <Select value={table} onValueChange={setTable}>
                      <SelectTrigger {...control} className="w-full text-[13px]">
                        <SelectValue placeholder="Choose a table" />
                      </SelectTrigger>
                      <SelectContent>
                        {tables.map((t) => (
                          <SelectItem key={t.name} value={t.name} icon={Table2} aside={rows(t.row_count)}>
                            {t.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </Field>
              ))
            )}
          </div>
        )}
      </div>
    </DbDialog>
  );
}
