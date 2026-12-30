import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Loader2, PanelLeft, Unplug, WifiOff } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { Button } from "@/components/ui/button";
import { useDbStore, type DbEngine, type DbTab } from "@/stores/dbStore";
import { useDatabaseList } from "@/hooks/useDbSchema";
import { TabActiveProvider, useTabActive, useTabKeydown } from "@/components/layout/TabActive";
import { DbSidebar } from "@/components/database/DbSidebar";
import { DbTabBar } from "@/components/database/DbTabBar";
import { TableViewer } from "@/components/database/TableViewer";
import { QueryTab } from "@/components/database/QueryTab";
import { TableStructureEditor } from "@/components/database/schema/TableStructureEditor";
import { ErDiagram } from "@/components/database/er/ErDiagram";
import { ObjectBrowser } from "@/components/database/ObjectBrowser";
import { useShowing, type ShownItem } from "@/lib/currentView";
import { isModKey } from "@/lib/modKey";
import type { DbConnectionRow } from "@/types/db";

const MIN_W = 200;
const MAX_W = 480;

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
    const first = databases.find((d) => d.is_default) ?? databases[0];
    useDbStore.getState().setActiveDatabase(poolId, first.name);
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
  const [sidebarWidth, setSidebarWidth] = useState(240);
  const drag = useRef<{ x: number; width: number } | null>(null);
  const endDrag = () => {
    drag.current = null;
  };

  return (
    <div className="flex h-full flex-col">
      {/* Top bar */}
      <div className="flex items-center justify-between border-b border-border px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            onClick={onBackToList}
            aria-label="Back to connections"
            title="Back to connections"
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            onClick={() => setSidebarOpen((o) => !o)}
            aria-label={sidebarOpen ? "Hide sidebar" : "Show sidebar"}
            title={sidebarOpen ? "Hide sidebar" : "Show sidebar"}
          >
            <PanelLeft className="h-4 w-4" />
          </Button>
          <span className="truncate text-sm font-medium">{connection.name}</span>
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="text-red-500 hover:text-red-500"
          onClick={onDisconnect}
          disabled={!!activity}
        >
          <Unplug className="mr-1.5 h-3.5 w-3.5" />
          Disconnect
        </Button>
      </div>

      {lostReason !== undefined && (
        <div
          role="alert"
          className="flex items-center gap-3 border-b border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs"
        >
          <WifiOff className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <div className="min-w-0 flex-1">
            <p className="font-medium">Connection lost. Your tabs and SQL are still here.</p>
            <p className="break-words text-muted-foreground">{lostReason}</p>
          </div>
          <Button
            size="sm"
            variant="outline"
            className="h-7 gap-1.5 text-xs"
            onClick={onReconnect}
            disabled={!!activity}
          >
            {activity === "connecting" && <Loader2 className="h-3 w-3 animate-spin" />}
            {activity === "connecting" ? "Reconnecting..." : "Reconnect"}
          </Button>
        </div>
      )}

      {/* Main area: sidebar + content */}
      <div className="flex flex-1 overflow-hidden">
        <div
          className="relative shrink-0 overflow-hidden transition-[width] duration-200"
          style={{ width: sidebarOpen ? sidebarWidth : 0 }}
          inert={!sidebarOpen}
        >
          <DbSidebar connection={connection} />
          {/* Resize handle */}
          <div
            className="absolute right-0 top-0 h-full w-1 cursor-col-resize hover:bg-[#007AFF]/30 active:bg-[#007AFF]/50"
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
        </div>

        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <DbTabBar connectionId={poolId} />

          <div className="flex-1 overflow-hidden">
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
      </div>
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
