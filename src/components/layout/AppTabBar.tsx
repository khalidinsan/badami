import { useState, useRef, useEffect, useCallback } from "react";
import {
  X,
  House,
  CalendarDays,
  FolderKanban,
  CheckSquare,
  Server,
  KeyRound,
  Globe,
  Database,
  BarChart3,
  Settings,
  Info,
  Plus,
  Pin,
  ChevronLeft,
  ChevronRight,
  Search,
  Sparkles,
  HardDrive,
} from "lucide-react";
import {
  DndContext,
  closestCenter,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  horizontalListSortingStrategy,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { closeInnerTab, confirmCloseTabs } from "./TabActive";
import { useAppTabStore, type AppTab, type AppTabType } from "@/stores/appTabStore";
import { useConfirmStore } from "@/lib/confirm";
import { cn } from "@/lib/utils";
import { isMacOS } from "@/lib/platform";
import { Input } from "@/components/ui/input";
import { Island } from "@/components/layout/Island";
import { NotificationBell } from "@/components/layout/NotificationBell";
import { TOOLBAR_BUTTON } from "./toolbarButton";

const ICON_MAP: Record<string, React.ComponentType<{ className?: string }>> = {
  House,
  CalendarDays,
  FolderKanban,
  CheckSquare,
  Server,
  HardDrive,
  KeyRound,
  Globe,
  Database,
  BarChart3,
  Settings,
  Info,
  // The name that saved tabs have
  Bot: Sparkles,
};

const NEW_TAB_OPTIONS_ALL: {
  type: AppTabType;
  title: string;
  icon: string;
  route: string;
  macOnly?: boolean;
}[] = [
  { type: "home", title: "Home", icon: "House", route: "/home" },
  { type: "planning", title: "Planning", icon: "CalendarDays", route: "/planning" },
  { type: "projects", title: "Projects", icon: "FolderKanban", route: "/projects" },
  { type: "tasks", title: "Tasks", icon: "CheckSquare", route: "/tasks" },
  { type: "servers", title: "Servers", icon: "Server", route: "/servers" },
  { type: "local-dev", title: "Local Dev", icon: "HardDrive", route: "/local-dev", macOnly: true },
  { type: "credentials", title: "Credentials", icon: "KeyRound", route: "/credentials" },
  { type: "api", title: "API", icon: "Globe", route: "/api" },
  { type: "database", title: "Database", icon: "Database", route: "/database" },
  { type: "ai", title: "AI Chat", icon: "Bot", route: "/ai" },
  { type: "stats", title: "Statistics", icon: "BarChart3", route: "/stats" },
  { type: "settings", title: "Settings", icon: "Settings", route: "/settings" },
];

const NEW_TAB_OPTIONS = NEW_TAB_OPTIONS_ALL.filter((o) => !o.macOnly || isMacOS());

const OPEN_DIALOG =
  '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]';

const scrollBehavior = (): ScrollBehavior =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";

/** Top of the window: the open tabs, what Badami is doing, and search, AI, and notifications. */
export function AppTabBar({ onSearch }: { onSearch: () => void }) {
  const { tabs, activeTabId, setActiveTab, closeTab, closeOtherTabs, closeTabsToRight, closeAllTabs, openTab, renameTab, reorderTabs, pinTab, unpinTab } =
    useAppTabStore();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [showScrollLeft, setShowScrollLeft] = useState(false);
  const [showScrollRight, setShowScrollRight] = useState(false);
  const [renamingTabId, setRenamingTabId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const renameInputRef = useRef<HTMLInputElement>(null);

  // dnd-kit sensors — require 5px movement before drag starts (prevents accidental drags on click)
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
  );

  // ── Overflow detection ──────────────────────────────────────────
  const checkOverflow = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    setShowScrollLeft(el.scrollLeft > SCROLL_SLACK);
    setShowScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - SCROLL_SLACK);
  }, []);

  useEffect(() => {
    checkOverflow();
    const el = scrollRef.current;
    if (!el) return;
    el.addEventListener("scroll", checkOverflow);
    const ro = new ResizeObserver(checkOverflow);
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", checkOverflow);
      ro.disconnect();
    };
  }, [checkOverflow, tabs.length]);

  const scrollBy = (left: number) =>
    scrollRef.current?.scrollBy({ left, behavior: scrollBehavior() });

  // A tab opened from elsewhere may be outside the visible part of the bar
  useEffect(() => {
    scrollRef.current
      ?.querySelector('[role="tab"][aria-selected="true"]')
      ?.scrollIntoView({ inline: "nearest", block: "nearest", behavior: scrollBehavior() });
  }, [activeTabId]);

  // ── Handlers ────────────────────────────────────────────────────
  const handleTabClick = (tab: AppTab) => {
    if (renamingTabId) return;
    setActiveTab(tab.id);
  };

  // Pinned tabs stay, so they are never part of the question
  const closeWhenSafe = async (closing: AppTab[], close: () => void) => {
    if (await confirmCloseTabs(closing.filter((t) => !t.pinned).map((t) => t.id))) close();
  };

  // Middle-click to close
  const handleMouseDown = (e: React.MouseEvent, tabId: string) => {
    if (e.button === 1) {
      e.preventDefault();
      void closeWhenSafe(tabs.filter((t) => t.id === tabId), () => closeTab(tabId));
    }
  };

  // Double-click to rename
  const handleDoubleClick = (tab: AppTab) => {
    setRenamingTabId(tab.id);
    setRenameValue(tab.title);
    setTimeout(() => renameInputRef.current?.select(), 0);
  };

  const handleRenameSubmit = () => {
    if (renamingTabId && renameValue.trim()) {
      renameTab(renamingTabId, renameValue.trim());
    }
    setRenamingTabId(null);
  };

  const handleNewTab = (option: (typeof NEW_TAB_OPTIONS)[number]) => {
    openTab({
      type: option.type,
      title: option.title,
      icon: option.icon,
      route: option.route,
    }, true);
  };

  // ── Drag & Drop (dnd-kit) ──────────────────────────────────────
  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    const oldIndex = tabs.findIndex((t) => t.id === active.id);
    const newIndex = tabs.findIndex((t) => t.id === over.id);
    if (oldIndex !== -1 && newIndex !== -1) {
      reorderTabs(oldIndex, newIndex);
    }
  };

  // ── Keyboard shortcuts (Cmd+1-9, Cmd+W; Ctrl outside macOS) ────
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const isMod = isMacOS() ? e.metaKey : e.ctrlKey;
      if (!isMod || e.altKey) return;

      // Cmd+W close active tab
      if (e.key === "w" && !e.shiftKey) {
        e.preventDefault();
        // Don't pull the page away from under an open dialog or question.
        if (useConfirmStore.getState().queue.length > 0 || document.querySelector(OPEN_DIALOG)) {
          return;
        }
        const state = useAppTabStore.getState();
        if (state.activeTabId && !closeInnerTab(state.activeTabId)) {
          state.closeTab(state.activeTabId);
        }
        return;
      }

      // Cmd+1-9 switch tabs
      const num = parseInt(e.key);
      if (num >= 1 && num <= 9) {
        e.preventDefault();
        const state = useAppTabStore.getState();
        const idx = num - 1;
        if (idx < state.tabs.length) {
          state.setActiveTab(state.tabs[idx].id);
        }
      }
    };

    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const tabIds = tabs.map((t) => t.id);

  const onAiPage = tabs.some((t) => t.id === activeTabId && t.type === "ai");

  return (
    // Above the backdrop of a drawer, so the tabs stay usable
    <div
      data-tauri-drag-region
      className="relative z-[41] flex h-[52px] shrink-0 items-center gap-1 px-4 select-none"
    >
      <div className="relative flex h-full min-w-0 flex-initial">
        {/* Scroll left indicator */}
        {showScrollLeft && (
          <button
            className={cn(SCROLL_BUTTON, "left-0")}
            aria-label="Scroll tabs left"
            onClick={() => scrollBy(-150)}
          >
            <ChevronLeft className="size-3.5" />
          </button>
        )}

        {/* Tabs scroll area */}
        <div
          ref={scrollRef}
          role="tablist"
          aria-label="Open tabs"
          className="flex h-full min-w-0 flex-initial scroll-px-7 items-center gap-1 overflow-x-auto overflow-y-hidden px-1"
          style={{ scrollbarWidth: "none" }}
        >
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
            <SortableContext items={tabIds} strategy={horizontalListSortingStrategy}>
              {tabs.map((tab) => (
                <SortableTab
                  key={tab.id}
                  tab={tab}
                  isActive={tab.id === activeTabId}
                  isRenaming={renamingTabId === tab.id}
                  renameValue={renameValue}
                  renameInputRef={renamingTabId === tab.id ? renameInputRef : undefined}
                  onRenameChange={setRenameValue}
                  onRenameSubmit={handleRenameSubmit}
                  onRenameCancel={() => setRenamingTabId(null)}
                  onClick={() => handleTabClick(tab)}
                  onMouseDown={(e) => handleMouseDown(e, tab.id)}
                  onDoubleClick={() => handleDoubleClick(tab)}
                  onClose={() => void closeWhenSafe([tab], () => closeTab(tab.id))}
                  onPin={() => pinTab(tab.id)}
                  onUnpin={() => unpinTab(tab.id)}
                  onCloseOthers={() =>
                    void closeWhenSafe(
                      tabs.filter((t) => t.id !== tab.id),
                      () => closeOtherTabs(tab.id),
                    )
                  }
                  onCloseRight={() =>
                    void closeWhenSafe(tabs.slice(tabs.indexOf(tab) + 1), () =>
                      closeTabsToRight(tab.id),
                    )
                  }
                  onCloseAll={() => void closeWhenSafe(tabs, closeAllTabs)}
                  onRenameStart={() => handleDoubleClick(tab)}
                />
              ))}
            </SortableContext>
          </DndContext>
        </div>

        {/* Scroll right indicator */}
        {showScrollRight && (
          <button
            className={cn(SCROLL_BUTTON, "right-0")}
            aria-label="Scroll tabs right"
            onClick={() => scrollBy(150)}
          >
            <ChevronRight className="size-3.5" />
          </button>
        )}
      </div>

      {/* New tab button */}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button aria-label="New tab" title="New tab" className={cn(TOOLBAR_BUTTON, "size-8")}>
            <Plus className="size-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          {NEW_TAB_OPTIONS.map((opt) => {
            const Icon = ICON_MAP[opt.icon] ?? CalendarDays;
            return (
              <DropdownMenuItem key={opt.type} onClick={() => handleNewTab(opt)}>
                <Icon className="mr-2 h-3.5 w-3.5" />
                {opt.title}
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>

      <div data-tauri-drag-region className="h-full min-w-2 flex-1" />
      {/* Gives way before the tabs do, but stays wide enough for its buttons */}
      <div className="flex shrink-[999] justify-center has-[[role=status]>*]:min-w-36 has-[[role=status]_button~*]:min-w-60">
        <Island />
      </div>
      <div data-tauri-drag-region className="h-full min-w-2 flex-1" />

      <div className="flex shrink-0 items-center gap-0.5">
        <button
          aria-label="Search"
          title={`Search (${isMacOS() ? "⌘K" : "Ctrl+K"})`}
          onClick={onSearch}
          className={TOOLBAR_BUTTON}
        >
          <Search className="size-[18px]" />
        </button>
        <button
          aria-label="AI Chat"
          title="AI Chat"
          aria-current={onAiPage ? "page" : undefined}
          onClick={() => useAppTabStore.getState().openPath("/ai")}
          className={cn(TOOLBAR_BUTTON, onAiPage && "bg-blue-soft text-blue-ink")}
        >
          <Sparkles className="size-[18px]" />
        </button>
        <NotificationBell />
      </div>
    </div>
  );
}

/** Less than this is only the padding at the end */
const SCROLL_SLACK = 6;

const SCROLL_BUTTON =
  "elev-card absolute top-1/2 z-10 grid size-6 -translate-y-1/2 place-items-center rounded-full bg-card text-ink-2 transition-colors hover:text-foreground";

// ── Sortable Tab Item ─────────────────────────────────────────────

interface SortableTabProps {
  tab: AppTab;
  isActive: boolean;
  isRenaming: boolean;
  renameValue: string;
  renameInputRef?: React.RefObject<HTMLInputElement | null>;
  onRenameChange: (v: string) => void;
  onRenameSubmit: () => void;
  onRenameCancel: () => void;
  onClick: () => void;
  onMouseDown: (e: React.MouseEvent) => void;
  onDoubleClick: () => void;
  onClose: () => void;
  onPin: () => void;
  onUnpin: () => void;
  onCloseOthers: () => void;
  onCloseRight: () => void;
  onCloseAll: () => void;
  onRenameStart: () => void;
}

function SortableTab({
  tab,
  isActive,
  isRenaming,
  renameValue,
  renameInputRef,
  onRenameChange,
  onRenameSubmit,
  onRenameCancel,
  onClick,
  onMouseDown,
  onDoubleClick,
  onClose,
  onPin,
  onUnpin,
  onCloseOthers,
  onCloseRight,
  onCloseAll,
  onRenameStart,
}: SortableTabProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: tab.id,
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  const IconComp = ICON_MAP[tab.icon] ?? CalendarDays;

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // Keys pressed in the rename field or on the close button are theirs
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onClick();
    } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const sibling =
        e.key === "ArrowLeft"
          ? e.currentTarget.previousElementSibling
          : e.currentTarget.nextElementSibling;
      if (sibling instanceof HTMLElement && sibling.role === "tab") sibling.focus();
    }
  };

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          ref={setNodeRef}
          style={style}
          {...attributes}
          {...listeners}
          role="tab"
          aria-roledescription={undefined}
          aria-selected={isActive}
          tabIndex={isActive ? 0 : -1}
          onKeyDown={handleKeyDown}
          onMouseDown={onMouseDown}
          onClick={onClick}
          onDoubleClick={onDoubleClick}
          className={cn(
            "group relative flex h-8 shrink-0 cursor-pointer animate-[view-state-in_160ms_ease-out] items-center gap-1.5 rounded-full px-3 text-[13px] font-medium transition-[background-color,color,box-shadow] duration-150 outline-none select-none focus-visible:ring-2 focus-visible:ring-ring/50",
            isActive
              ? "elev-card bg-card text-foreground"
              : "text-ink-2 hover:bg-card/60 hover:text-foreground",
            isDragging && "opacity-50 z-50",
          )}
        >
          {tab.pinned && <Pin className="size-3 shrink-0 -rotate-45 text-muted-foreground" />}
          <IconComp className={cn("size-3.5 shrink-0", isActive ? "text-primary" : "opacity-80")} />

          {isRenaming ? (
            <Input
              ref={renameInputRef}
              value={renameValue}
              onChange={(e) => onRenameChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") onRenameSubmit();
                if (e.key === "Escape") onRenameCancel();
                e.stopPropagation();
              }}
              onBlur={onRenameSubmit}
              className="h-5 w-[90px] rounded-md border-0 bg-track px-1.5 text-[13px] focus-visible:ring-1 md:text-[13px]"
              autoFocus
              onClick={(e) => e.stopPropagation()}
            />
          ) : (
            <span className="max-w-[120px] truncate">{tab.title}</span>
          )}

          {!tab.pinned && !isRenaming && (
            <button
              aria-label={`Close ${tab.title}`}
              className="-mr-1 grid size-4 shrink-0 place-items-center rounded-full opacity-0 transition-opacity hover:bg-track focus-visible:opacity-100 group-hover:opacity-70 group-focus-visible:opacity-70"
              onClick={(e) => {
                e.stopPropagation();
                onClose();
              }}
              onMouseDown={(e) => e.stopPropagation()}
            >
              <X className="size-3" />
            </button>
          )}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        {!tab.pinned ? (
          <ContextMenuItem onClick={onPin}>
            <Pin className="mr-2 h-3.5 w-3.5" />
            Pin tab
          </ContextMenuItem>
        ) : (
          <ContextMenuItem onClick={onUnpin}>
            <Pin className="mr-2 h-3.5 w-3.5" />
            Unpin tab
          </ContextMenuItem>
        )}
        <ContextMenuItem onClick={onRenameStart}>
          Rename
        </ContextMenuItem>
        <ContextMenuSeparator />
        {!tab.pinned && (
          <ContextMenuItem onClick={onClose}>
            Close
          </ContextMenuItem>
        )}
        <ContextMenuItem onClick={onCloseOthers}>
          Close others
        </ContextMenuItem>
        <ContextMenuItem onClick={onCloseRight}>
          Close to the right
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onClick={onCloseAll}>
          Close all
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
