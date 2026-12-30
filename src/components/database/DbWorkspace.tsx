import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowLeft,
  Download,
  PanelLeft,
  RotateCcw,
  Unplug,
  Upload,
  WifiOff,
  X,
} from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { Segmented } from "@/components/ui/segmented";
import { StatusPill } from "@/components/ui/status-pill";
import { useDbStore, type DbEngine, type DbTab } from "@/stores/dbStore";
import {
  databaseToShow,
  refreshDatabases,
  refreshTables,
  useDatabaseList,
} from "@/hooks/useDbSchema";
import { notifyTableChanged } from "@/hooks/useTableData";
import { TabActiveProvider, useTabActive, useTabKeydown } from "@/components/layout/TabActive";
import { DbSidebar } from "@/components/database/DbSidebar";
import { DbTabBar } from "@/components/database/DbTabBar";
import { TableViewer } from "@/components/database/TableViewer";
import { QueryTab } from "@/components/database/QueryTab";
import { TableStructureEditor } from "@/components/database/schema/TableStructureEditor";
import { ErDiagram } from "@/components/database/er/ErDiagram";
import { ObjectBrowser } from "@/components/database/ObjectBrowser";
import { ExportModal } from "@/components/database/transfer/ExportModal";
import { ImportModal } from "@/components/database/transfer/ImportModal";
import { placeOf, tunnelServer, useServersById } from "@/components/database/connectionMeta";
import { useShowing, type ShownItem } from "@/lib/currentView";
import { ENGINE_LABELS, explainFailure, stopConnecting } from "@/lib/dbConnections";
import { isModKey } from "@/lib/modKey";
import type { DbConnectionRow } from "@/types/db";

const MIN_W = 200;
const MAX_W = 480;
const SPRING = { type: "spring", stiffness: 420, damping: 34 } as const;

type View = "tables" | "query" | "diagram";
type TransferKind = "import" | "export";
interface Transfer {
  /** The one that was selected when it was opened */
  database?: string;
  /** Goes on in the Island */
  hidden: boolean;
}

interface DbWorkspaceProps {
  connection: DbConnectionRow;
  /** False while the list or another connection is shown */
  isVisible: boolean;
  onBackToList: () => void;
  onReconnect: () => void;
  onDisconnect: () => void;
}

/** Everything open on one connection. Its tabs never run against another one. */
export function DbWorkspace(props: DbWorkspaceProps) {
  const page = useTabActive();
  const isActive = page.isActive && props.isVisible;
  const active = useMemo(() => ({ tabId: page.tabId, isActive }), [page.tabId, isActive]);
  return (
    <TabActiveProvider value={active}>
      <Workspace {...props} />
    </TabActiveProvider>
  );
}

function describeTab(tab: DbTab | undefined): ShownItem | null {
  const details = { database: tab?.database };
  if (tab?.type === "query") {
    return { kind: "sql_query", title: tab.title, details: { ...details, sql: tab.sqlContent ?? "" } };
  }
  return tab?.tableName ? { kind: "table", title: tab.tableName, details } : null;
}

function Workspace({ connection, onBackToList, onReconnect, onDisconnect }: DbWorkspaceProps) {
  const poolId = connection.id;
  const { isActive } = useTabActive();
  const tabs = useDbStore(useShallow((s) => s.tabs.filter((t) => t.connectionId === poolId)));
  const activeTabId = useDbStore((s) => s.activeTabIds[poolId]);
  const activeDatabase = useDbStore((s) => s.activeDatabases[poolId]);
  const lostReason = useDbStore((s) => s.lostPools[poolId]);
  const activity = useDbStore((s) => s.poolActivity[poolId]);
  const connected = useDbStore((s) => s.activePoolIds.has(poolId));
  const attemptError = useDbStore((s) => s.attempts[poolId]?.error);
  const { items: databases } = useDatabaseList(poolId);
  const shownTab = tabs.find((t) => t.id === activeTabId);
  useShowing({
    kind: "db_connection",
    id: poolId,
    title: connection.name,
    details: { database: activeDatabase, view: shownTab?.type },
  });
  useShowing(describeTab(shownTab));

  // Start in the default database, also when the selected one was dropped
  useEffect(() => {
    if (!databases?.length || databases.some((d) => d.name === activeDatabase)) return;
    const first = databaseToShow(databases, activeDatabase);
    if (first !== undefined) useDbStore.getState().setActiveDatabase(poolId, first);
  }, [databases, activeDatabase, poolId]);

  // Tabs mount on their first visit and then stay
  const [visited, setVisited] = useState<Set<string>>(new Set());
  if (activeTabId && !visited.has(activeTabId)) setVisited(new Set(visited).add(activeTabId));

  useTabKeydown((e) => {
    if (!isModKey(e) || e.altKey || e.key.toLowerCase() !== "t") return;
    e.preventDefault();
    if (e.shiftKey) useDbStore.getState().reopenClosedQuery(poolId);
    else useDbStore.getState().openQueryTab(poolId);
  });

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState(244);
  const drag = useRef<{ x: number; width: number } | null>(null);
  const endDrag = () => {
    drag.current = null;
  };

  // A running transfer can be hidden, so it stays mounted until it says it is done
  const [transfers, setTransfers] = useState<Partial<Record<TransferKind, Transfer>>>({});
  const changeTransfer = (kind: TransferKind, transfer: Transfer | undefined) =>
    setTransfers((current) => ({ ...current, [kind]: transfer }));
  const openTransfer = (kind: TransferKind) =>
    changeTransfer(kind, { ...(transfers[kind] ?? { database: activeDatabase }), hidden: false });

  const server = tunnelServer(connection, useServersById());
  const engine = ENGINE_LABELS[connection.engine] ?? connection.engine;
  const canUseDatabase = connected && !!activeDatabase;

  const view: View = shownTab?.type === "query" ? "query" : shownTab?.type === "er" ? "diagram" : "tables";
  /** The tab that was shown last in each view, to come back to */
  const lastTabs = useRef<Partial<Record<View, string>>>({});
  if (shownTab) lastTabs.current[view] = shownTab.id;
  const showView = (next: View) => {
    const { setActiveTab, openTab, openQueryTab } = useDbStore.getState();
    const matches = tabs.filter((t) =>
      next === "tables" ? t.type !== "query" && t.type !== "er" : t.type === (next === "query" ? "query" : "er"),
    );
    const tab =
      next === "diagram"
        ? matches.find((t) => t.database === activeDatabase)
        : (matches.find((t) => t.id === lastTabs.current[next]) ?? matches[0]);
    if (tab) setActiveTab(tab.id);
    else if (next === "query") openQueryTab(poolId);
    else if (next === "diagram") {
      openTab({
        type: "er",
        title: `Diagram: ${activeDatabase}`,
        connectionId: poolId,
        database: activeDatabase,
      });
    }
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center pl-4">
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onBackToList}
          aria-label="Back to connections"
          title="Back to connections"
        >
          <ArrowLeft />
        </Button>
        <PageHeader
          title={connection.name}
          subtitle={
            server ? `${engine} through ${server.name}` : `${engine}, ${placeOf(connection)}`
          }
          className="min-w-0 flex-1 pl-2"
          actions={
            <>
              {activity ? (
                <StatusPill tone="working">
                  {activity === "connecting" ? "Connecting" : activity === "stopping" ? "Stopping" : "Disconnecting"}
                </StatusPill>
              ) : lostReason !== undefined ? (
                <StatusPill tone="slow">Connection lost</StatusPill>
              ) : (
                <StatusPill tone="ok">Connected</StatusPill>
              )}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => openTransfer("import")}
                disabled={!canUseDatabase && !transfers.import}
              >
                <Upload />
                Import
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => openTransfer("export")}
                disabled={!canUseDatabase && !transfers.export}
              >
                <Download />
                Export
              </Button>
              <Button variant="ghost" size="sm" onClick={onDisconnect} disabled={!!activity}>
                <Unplug />
                Disconnect
              </Button>
            </>
          }
        />
      </div>

      <AnimatePresence initial={false}>
        {lostReason !== undefined && (
          <motion.div
            role="alert"
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={SPRING}
            className="mx-6 mb-3 flex shrink-0 items-center gap-3 rounded-2xl bg-warning-soft px-4 py-2.5 text-warning-ink"
          >
            <WifiOff className="size-4 shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-semibold">
                {attemptError
                  ? `${explainFailure(connection, attemptError).title}. Your tabs and SQL are still here.`
                  : "Connection lost. Your tabs and SQL are still here."}
              </p>
              <p className="text-xs break-words select-text">{attemptError ?? lostReason}</p>
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={onReconnect}
              loading={activity === "connecting"}
              disabled={!!activity}
            >
              <RotateCcw />
              {activity === "connecting" ? "Reconnecting" : activity ? "Closing" : "Reconnect"}
            </Button>
            {activity === "connecting" && (
              <Button size="sm" variant="ghost" onClick={() => stopConnecting(poolId)}>
                <X />
                Stop
              </Button>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      <div className="flex shrink-0 items-center gap-2 px-6 pb-3">
        <Button
          variant="ghost"
          size="icon-sm"
          className="-ml-2"
          onClick={() => setSidebarOpen((o) => !o)}
          aria-label={sidebarOpen ? "Hide sidebar" : "Show sidebar"}
          aria-expanded={sidebarOpen}
          title={sidebarOpen ? "Hide sidebar" : "Show sidebar"}
        >
          <PanelLeft />
        </Button>
        <Segmented
          label="View"
          value={view}
          onChange={showView}
          options={[
            { value: "tables", label: "Tables" },
            { value: "query", label: "Query" },
            { value: "diagram", label: "Diagram", disabled: view !== "diagram" && !canUseDatabase },
          ]}
        />
        <DbTabBar connectionId={poolId} />
      </div>

      {/* Main area: sidebar + content */}
      <div className="flex min-h-0 flex-1 gap-4 px-6 pb-6">
        <motion.div
          className="relative shrink-0"
          style={{ width: sidebarWidth }}
          initial={false}
          animate={
            sidebarOpen
              ? { opacity: 1, x: 0, display: "block" }
              : { opacity: 0, x: -12, transitionEnd: { display: "none" } }
          }
          transition={{ duration: 0.16, ease: "easeOut" }}
          inert={!sidebarOpen}
        >
          <DbSidebar connection={connection} />
          {/* Resize handle, in the gap next to the card */}
          <div
            className="absolute top-4 -right-2.5 bottom-4 w-1 cursor-col-resize rounded-full transition-colors hover:bg-primary/30 active:bg-primary/50"
            onPointerDown={(e) => {
              drag.current = { x: e.clientX, width: sidebarWidth };
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              if (!drag.current) return;
              const width = drag.current.width + e.clientX - drag.current.x;
              setSidebarWidth(Math.min(MAX_W, Math.max(MIN_W, width)));
            }}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
          />
        </motion.div>

        <div className="min-w-0 flex-1">
          {tabs
            .filter((t) => visited.has(t.id))
            .map((tab) => (
              <div key={tab.id} className={tab.id === activeTabId ? "h-full" : "hidden"}>
                <TabBody
                  tab={tab}
                  engine={connection.engine as DbEngine}
                  isActive={isActive && tab.id === activeTabId}
                />
              </div>
            ))}
        </div>
      </div>

      {transfers.export && (
        <ExportModal
          poolId={poolId}
          database={transfers.export.database}
          hidden={transfers.export.hidden}
          onHiddenChange={(hidden) => changeTransfer("export", { ...transfers.export, hidden })}
          onClose={() => changeTransfer("export", undefined)}
        />
      )}
      {transfers.import && (
        <ImportModal
          poolId={poolId}
          database={transfers.import.database}
          hidden={transfers.import.hidden}
          onHiddenChange={(hidden) => changeTransfer("import", { ...transfers.import, hidden })}
          onClose={() => changeTransfer("import", undefined)}
          onComplete={() => {
            const database = transfers.import?.database;
            void refreshDatabases(poolId);
            if (database) void refreshTables(poolId, database);
            notifyTableChanged({ poolId, database: database ?? null, table: null });
          }}
        />
      )}
    </div>
  );
}

/** Memoized, because typing SQL in one tab replaces the list of tabs. */
const TabBody = memo(function TabBody({
  tab,
  engine,
  isActive,
}: {
  tab: DbTab;
  engine: DbEngine;
  isActive: boolean;
}) {
  const poolId = tab.connectionId;
  const setTabDirty = useDbStore((s) => s.setTabDirty);
  // A second Database page shows the same tabs. Only take back what was reported
  // here, so its clean copy doesn't hide the edits in the other one.
  const reported = useRef(false);
  const onDirtyChange = useCallback(
    (dirty: boolean) => {
      if (dirty === reported.current) return;
      reported.current = dirty;
      setTabDirty(tab.id, dirty);
    },
    [setTabDirty, tab.id],
  );
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  if (tab.type === "objects") return <ObjectBrowser poolId={poolId} engine={engine} />;
  if (tab.type === "query") {
    return (
      <QueryTab tab={tab} engine={engine} isActive={isActive} onDirtyChange={onDirtyChange} />
    );
  }
  if (tab.type === "er") {
    return <ErDiagram poolId={poolId} connectionId={poolId} database={tab.database} />;
  }
  if (!tab.tableName) return null;
  const Table = tab.type === "table" ? TableViewer : TableStructureEditor;
  return (
    <Table
      poolId={poolId}
      tableName={tab.tableName}
      engine={engine}
      database={tab.database}
      isActive={isActive}
      onDirtyChange={onDirtyChange}
    />
  );
});
