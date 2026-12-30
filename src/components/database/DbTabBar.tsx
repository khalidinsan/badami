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
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

const ICONS: Record<DbTab["type"], typeof X> = {
  objects: LayoutGrid,
  table: Table2,
  structure: Columns3,
  er: Workflow,
  query: FileCode2,
};

export function DbTabBar({ connectionId }: { connectionId: string }) {
  const tabIds = useDbStore(
    useShallow((s) => s.tabs.filter((t) => t.connectionId === connectionId).map((t) => t.id)),
  );
  const activeTabId = useDbStore((s) => s.activeTabIds[connectionId]);
  const openQueryTab = useDbStore((s) => s.openQueryTab);

  return (
    <div className="flex h-9 min-w-0 flex-1 items-center">
      <div role="tablist" aria-label="Open tabs" className="flex h-full min-w-0 items-center gap-1 overflow-x-auto overflow-y-hidden [scrollbar-width:none]">
        {tabIds.map((id) => (
          <Tab key={id} tabId={id} isActive={id === activeTabId} />
        ))}
      </div>
      <Button
        variant="ghost"
        size="icon-sm"
        className="ml-1"
        onClick={() => openQueryTab(connectionId)}
        aria-label="New query"
        title="New query (Cmd+T)"
      >
        <Plus />
      </Button>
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

  const Icon = ICONS[type];
  const closable = type !== "objects";
  const element = (
    <div
      ref={ref}
      role="tab"
      tabIndex={0}
      aria-selected={isActive}
      title={closable && database ? `${title} in ${database}` : title}
      className={cn(
        "group flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-xl px-3 text-[13px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        isActive ? "bg-card font-medium text-foreground" : "text-ink-2 hover:bg-card/60 hover:text-foreground",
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
      <Icon className={cn("size-3.5 shrink-0", isActive ? "text-primary" : "text-muted-foreground")} />
      <span className="max-w-[150px] truncate">{title}</span>
      {isDirty && (
        <span
          role="img"
          aria-label={type === "query" ? "Query running" : "Unapplied changes"}
          title={type === "query" ? "Query running" : "Unapplied changes"}
          className="shrink-0"
        >
          {type === "query" ? (
            <Spinner className="size-3 text-primary" />
          ) : (
            <span className="block size-2 rounded-full bg-almond" />
          )}
        </span>
      )}
      {closable && (
        <button
          className="-mr-1 shrink-0 rounded-full p-0.5 text-muted-foreground opacity-0 transition-opacity hover:bg-track hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
          aria-label={`Close ${title}`}
          onClick={(e) => {
            e.stopPropagation();
            closeThis();
          }}
        >
          <X className="size-3" />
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
