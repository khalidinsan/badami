import { memo, useEffect, useRef } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowRightToLine,
  CircleX,
  Columns3,
  FileCode2,
  LayoutGrid,
  Plus,
  RotateCcw,
  SquareX,
  Table2,
  Workflow,
  X,
} from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useDbStore, type DbTab } from "@/stores/dbStore";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import type { MenuDef } from "@/components/ui/menu";
import { EASE_LEAVE, EASE_OUT, GLIDE } from "@/components/ui/motion";
import { Tip } from "@/components/ui/tooltip";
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
      <div role="tablist" aria-label="Open tabs" className="flex h-full min-w-0 items-center gap-1 overflow-x-auto overflow-y-hidden isolate [scrollbar-width:none]">
        <AnimatePresence initial={false}>
          {tabIds.map((id) => (
            <motion.div
              key={id}
              className="shrink-0"
              initial={{ width: 0, opacity: 0 }}
              animate={{ width: "auto", opacity: 1, transition: { duration: 0.2, ease: EASE_OUT } }}
              exit={{ width: 0, opacity: 0, overflow: "hidden", transition: { duration: 0.12, ease: EASE_LEAVE } }}
            >
              <Tab tabId={id} isActive={id === activeTabId} />
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
      <Tip label="New query" keys="⌘T" side="bottom">
        <Button
          variant="ghost"
          size="icon-sm"
          className="ml-1"
          onClick={() => openQueryTab(connectionId)}
          aria-label="New query"
        >
          <Plus />
        </Button>
      </Tip>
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
        "group relative flex h-8 w-max cursor-pointer items-center gap-1.5 rounded-xl px-3 text-[13px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        isActive ? "font-medium text-foreground" : "text-ink-2 hover:bg-card/60 hover:text-foreground",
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
      {isActive && (
        <motion.span
          layoutId={`db-tab-${connectionId}`}
          layoutDependency={tabId}
          className="absolute inset-0 -z-10 rounded-xl bg-card"
          transition={GLIDE}
        />
      )}
      <Icon className={cn("size-3.5 shrink-0", isActive ? "text-primary" : "text-muted-foreground")} />
      <span className="max-w-[150px] truncate">{title}</span>
      {isDirty && (
        <span
          role="img"
          aria-label={type === "query" ? "Query running" : "Changes not saved"}
          title={type === "query" ? "Query running" : "Changes not saved"}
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

  const menu = (): MenuDef => ({
    groups: [
      {
        items: [
          closable && { label: "Close", icon: X, onSelect: closeThis },
          closable && { label: "Close others", icon: CircleX, onSelect: () => close((i, own) => i !== own) },
          closable && { label: "Close to the right", icon: ArrowRightToLine, onSelect: () => close((i, own) => i > own) },
          { label: "Close all", icon: SquareX, onSelect: () => close(() => true) },
        ],
      },
      {
        items: [
          {
            label: "Reopen closed query",
            icon: RotateCcw,
            keys: "⇧⌘T",
            disabled: !canReopen,
            onSelect: () => reopenClosedQuery(connectionId),
          },
        ],
      },
    ],
  });
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{element}</ContextMenuTrigger>
      <ContextMenuContent menu={menu} />
    </ContextMenu>
  );
});
