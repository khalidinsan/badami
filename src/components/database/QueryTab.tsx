import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { save } from "@tauri-apps/plugin-dialog";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { toast } from "sonner";
import { QueryEditor, type QueryEditorHandle } from "./QueryEditor";
import { QueryToolbar } from "./QueryToolbar";
import { QueryResults } from "./QueryResults";
import { QueryHistory } from "./QueryHistory";
import { SavedQueries } from "./SavedQueries";
import { ExportModal } from "./transfer/ExportModal";
import { EASE_LEAVE, EASE_OUT, useFlash } from "@/components/ui/motion";
import { useTabKeydown } from "@/components/layout/TabActive";
import { useDatabaseList, useTableList } from "@/hooks/useDbSchema";
import { useQueryEditor } from "@/hooks/useQueryEditor";
import { useDbStore, type DbEngine, type DbTab } from "@/stores/dbStore";
import type { StatementResult } from "@/lib/dbApi";
import { refreshAfterScript } from "@/lib/dbTableActions";
import { toastError } from "@/lib/errors";
import { isModKey } from "@/lib/modKey";
import {
  explainStatements,
  splitStatements,
  toInsertStatements,
} from "@/lib/sqlDialect";

interface QueryTabProps {
  tab: DbTab;
  engine: DbEngine;
  isActive: boolean;
  /** Reports whether closing the tab would stop a running query */
  onDirtyChange: (dirty: boolean) => void;
}

export function QueryTab({ tab, engine, isActive, onDirtyChange }: QueryTabProps) {
  const { id: tabId, connectionId: poolId, database } = tab;
  const sql = tab.sqlContent ?? "";
  const connected = useDbStore((s) => s.activePoolIds.has(poolId));
  const { updateTabSql, updateTabDatabase, openQueryTab } = useDbStore.getState();

  const editor = useRef<QueryEditorHandle>(null);
  const [sidePanel, setSidePanel] = useState<"history" | "saved" | "save" | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [hasSelection, setHasSelection] = useState(false);
  const [needsSelection, askForSelection] = useFlash(2000);
  const [writing, setWriting] = useState(false);
  const [exporting, setExporting] = useState<{
    sql: string;
    format: "csv" | "json";
    database?: string;
    hidden: boolean;
  } | null>(null);

  const { run, runStatements, stop } = useQueryEditor(poolId, tabId);
  const status = run?.status === "running" || run?.status === "stopping" ? run.status : "idle";
  const isBusy = status !== "idle";
  useEffect(() => onDirtyChange(isBusy), [isBusy, onDirtyChange]);

  const databases = useDatabaseList(poolId).items;
  const databaseNames = useMemo(
    () => (engine === "sqlite" ? [] : (databases ?? []).map((d) => d.name)),
    [databases, engine],
  );
  const tables = useTableList(poolId, database).items;
  const tableNames = useMemo(() => (tables ?? []).map((t) => t.name), [tables]);

  const execute = async (statements: string[]) => {
    if (isBusy || !connected || statements.length === 0) return;
    setSelected(null);
    await runStatements(statements, database ?? null);
    refreshAfterScript(poolId, database ?? null, statements);
  };
  const handleRun = () => void execute(splitStatements(sql, engine));
  const handleRunSelection = () => {
    const selection = editor.current?.getSelection() ?? "";
    if (!selection.trim()) {
      askForSelection();
      return;
    }
    void execute(splitStatements(selection, engine));
  };
  const handleExplain = () => {
    const selection = editor.current?.getSelection() ?? "";
    const statements = splitStatements(selection.trim() ? selection : sql, engine);
    void execute(explainStatements(statements, engine));
  };

  useTabKeydown((e) => {
    if (!isActive || !isModKey(e) || e.shiftKey || e.altKey) return;
    if (e.key === "s") {
      e.preventDefault();
      setSidePanel("save");
    } else if (e.key === "e") {
      e.preventDefault();
      handleExplain();
    }
  });

  /** Load a query here, or in a new tab when this one already has other SQL. */
  const handleLoad = (loaded: string) => {
    if (loaded === sql) return;
    if (sql.trim()) openQueryTab(poolId, { sql: loaded, database });
    else updateTabSql(tabId, loaded);
  };

  const exportInserts = useCallback(
    async (result: StatementResult) => {
      if (!result.columns) return;
      const content = toInsertStatements(
        engine,
        "table_name",
        result.columns.map((c) => c.name),
        result.rows,
      );
      try {
        const path = await save({
          defaultPath: "query_result.sql",
          filters: [{ name: "SQL", extensions: ["sql"] }],
        });
        if (!path) return;
        setWriting(true);
        await writeTextFile(path, content);
        toast.success(`Exported ${result.rows.length.toLocaleString()} rows`, {
          description: `Saved to ${path}. Replace table_name with your table.`,
        });
      } catch (err) {
        toastError("Couldn't export the rows", err, () => void exportInserts(result));
      } finally {
        setWriting(false);
      }
    },
    [engine],
  );
  const ranIn = run?.database ?? undefined;
  /** A hidden export goes on, so asking again only shows it */
  const exportAll = useCallback(
    (statement: string, format: "csv" | "json") =>
      setExporting((current) =>
        current ? { ...current, hidden: false } : { sql: statement, format, database: ranIn, hidden: false },
      ),
    [ranIn],
  );

  const selectResult = useCallback((position: number) => setSelected(position), []);

  return (
    <div className="@container relative -mx-6 h-full overflow-x-clip px-6">
      <div className="flex h-full gap-4">
        <div className="flex min-w-0 flex-1 flex-col">
          <QueryToolbar
            onRun={handleRun}
            onRunSelection={handleRunSelection}
            hasSelection={hasSelection}
            needsSelection={needsSelection}
            onStop={() => void stop()}
            onExplain={handleExplain}
            onSave={() => setSidePanel("save")}
            onToggleHistory={() => setSidePanel((p) => (p === "history" ? null : "history"))}
            onToggleSaved={() =>
              setSidePanel((p) => (p === "saved" || p === "save" ? null : "saved"))
            }
            panel={sidePanel}
            status={status}
            startedAt={run?.startedAt}
            connected={connected}
            databases={databaseNames}
            databaseLabel={engine === "postgresql" ? "schema" : "database"}
            database={database}
            onDatabaseChange={(name) => updateTabDatabase(tabId, name)}
          />

          <QueryEditor
            ref={editor}
            value={sql}
            onChange={(value) => updateTabSql(tabId, value)}
            engine={engine}
            tableNames={tableNames}
            onRun={handleRun}
            onRunSelection={handleRunSelection}
            onSelectionChange={setHasSelection}
            className="min-h-[120px] flex-[2]"
          />

          {run && (
            <motion.div
              className="mt-4 min-h-0 flex-[3]"
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ type: "spring", stiffness: 420, damping: 34 }}
            >
              <QueryResults
                run={run}
                selected={selected}
                onSelect={selectResult}
                connected={connected}
                onExportInserts={exportInserts}
                exporting={writing}
                onExportAll={exportAll}
              />
            </motion.div>
          )}
        </div>

        <AnimatePresence initial={false} mode="popLayout">
          {sidePanel && (
            <motion.aside
              key="panel"
              // Over the editor when there is no room next to it
              className="surface-card w-72 max-w-full shrink-0 overflow-hidden @max-3xl:absolute @max-3xl:inset-y-0 @max-3xl:right-6 @max-3xl:z-20 @max-3xl:elev-pop"
              initial={{ x: "calc(100% + 24px)" }}
              animate={{ x: 0, transition: { duration: 0.44, ease: EASE_OUT } }}
              exit={{ x: "calc(100% + 24px)", transition: { duration: 0.22, ease: EASE_LEAVE } }}
            >
              <div
                key={sidePanel === "history" ? "history" : "saved"}
                className="h-full animate-[ov-fade-in_200ms_ease-out]"
              >
                {sidePanel === "history" ? (
                  <QueryHistory
                    connectionId={poolId}
                    onSelect={handleLoad}
                    onClose={() => setSidePanel(null)}
                  />
                ) : (
                  <SavedQueries
                    connectionId={poolId}
                    currentSql={sql}
                    saving={sidePanel === "save"}
                    onSavingChange={(saving) => setSidePanel(saving ? "save" : "saved")}
                    onSelect={handleLoad}
                    onClose={() => setSidePanel(null)}
                  />
                )}
              </div>
            </motion.aside>
          )}
        </AnimatePresence>
      </div>

      {exporting && (
        <ExportModal
          poolId={poolId}
          database={exporting.database}
          initialQuery={exporting.sql}
          initialFormat={exporting.format}
          hidden={exporting.hidden}
          onHiddenChange={(hidden) => setExporting((current) => current && { ...current, hidden })}
          onClose={() => setExporting(null)}
        />
      )}
    </div>
  );
}
