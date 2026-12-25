import { memo, useEffect, useRef } from "react";
import { X, Table2, FileCode2, LayoutGrid, Plus, Workflow, Columns3 } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useDbStore, type DbTab } from "@/stores/dbStore";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { cn } from "@/lib/utils";

const ICONS: Record<DbTab["type"], { icon: typeof X; color: string }> = {
  objects: { icon: LayoutGrid, color: "text-amber-400" },
  table: { icon: Table2, color: "text-blue-400" },
  structure: { icon: Columns3, color: "text-purple-400" },
  er: { icon: Workflow, color: "text-teal-400" },
  query: { icon: FileCode2, color: "text-green-400" },
};

export function DbTabBar({ connectionId }: { connectionId: string }) {
  const tabIds = useDbStore(
    useShallow((s) => s.tabs.filter((t) => t.connectionId === connectionId).map((t) => t.id)),
  );
  const activeTabId = useDbStore((s) => s.activeTabIds[connectionId]);
  const openQueryTab = useDbStore((s) => s.openQueryTab);

  return (
    <div className="flex h-9 shrink-0 items-center border-b border-white/10 bg-background/40 px-1">
      <div role="tablist" className="flex h-full min-w-0 items-center overflow-x-auto overflow-y-hidden [scrollbar-width:none]">
        {tabIds.map((id) => (
          <Tab key={id} tabId={id} isActive={id === activeTabId} />
        ))}
      </div>
      <button
        className="ml-1 flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-white/10 hover:text-foreground"
        onClick={() => openQueryTab(connectionId)}
        aria-label="New query"
        title="New query (Cmd+T)"
      >
        <Plus className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

const Tab = memo(function Tab({ tabId, isActive }: { tabId: string; isActive: boolean }) {
  const { type, title, database, connectionId } = useDbStore(
    useShallow((s) => {
      const tab = s.tabs.find((t) => t.id === tabId);
      return {
        type: tab?.type ?? "query",
        title: tab?.title ?? "",
        database: tab?.database,
        connectionId: tab?.connectionId ?? "",
      };
    }),
  );
  const isDirty = useDbStore((s) => s.dirtyTabIds.has(tabId));
  const canReopen = useDbStore((s) => s.closedQueries.some((t) => t.connectionId === connectionId));
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (isActive) ref.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [isActive]);

  const { setActiveTab, requestCloseTabs, reopenClosedQuery } = useDbStore.getState();
  const close = (which: (index: number, own: number) => boolean) => {
    const tabs = useDbStore.getState().tabs.filter((t) => t.connectionId === connectionId);
    const own = tabs.findIndex((t) => t.id === tabId);
    void requestCloseTabs(
      tabs.filter((t, i) => t.type !== "objects" && which(i, own)).map((t) => t.id),
    );
  };
  const closeThis = () => close((i, own) => i === own);

  const { icon: Icon, color } = ICONS[type];
  const closable = type !== "objects";
  const element = (
    <div
      ref={ref}
      role="tab"
      tabIndex={0}
      aria-selected={isActive}
      title={closable && database ? `${title} in ${database}` : title}
      className={cn(
        "group relative flex h-full shrink-0 cursor-pointer items-center gap-1.5 border-r border-white/10 px-3 text-xs transition-colors first:border-l first:border-l-white/10",
        isActive
          ? "bg-background text-foreground after:absolute after:bottom-0 after:left-0 after:right-0 after:h-[2px] after:bg-[#007AFF]"
          : "text-muted-foreground hover:bg-white/5 hover:text-foreground/70",
      )}
      onClick={() => setActiveTab(tabId)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
        e.preventDefault();
        setActiveTab(tabId);
      }}
      onAuxClick={(e) => {
        if (e.button === 1 && closable) closeThis();
      }}
    >
      <Icon className={cn("h-3 w-3 shrink-0", color, !isActive && "opacity-50")} />
      <span className="max-w-[120px] truncate">{title}</span>
      {isDirty && (
        <span
          role="img"
          aria-label={type === "query" ? "Query running" : "Unapplied changes"}
          title={type === "query" ? "Query running" : "Unapplied changes"}
          className={cn(
            "h-1.5 w-1.5 shrink-0 rounded-full",
            type === "query" ? "animate-pulse bg-green-500" : "bg-amber-500",
          )}
        />
      )}
      {closable && (
        <button
          className="ml-0.5 shrink-0 rounded p-0.5 opacity-0 hover:bg-white/10 focus-visible:opacity-100 group-hover:opacity-60"
          aria-label={`Close ${title}`}
          onClick={(e) => {
            e.stopPropagation();
            closeThis();
          }}
        >
          <X className="h-2.5 w-2.5" />
        </button>
      )}
    </div>
  );

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{element}</ContextMenuTrigger>
      <ContextMenuContent>
        {closable && (
          <>
            <ContextMenuItem onClick={closeThis}>Close</ContextMenuItem>
            <ContextMenuItem onClick={() => close((i, own) => i !== own)}>
              Close others
            </ContextMenuItem>
            <ContextMenuItem onClick={() => close((i, own) => i > own)}>
              Close to the right
            </ContextMenuItem>
          </>
        )}
        <ContextMenuItem onClick={() => close(() => true)}>Close all</ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem disabled={!canReopen} onClick={() => reopenClosedQuery(connectionId)}>
          Reopen closed query
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
});
