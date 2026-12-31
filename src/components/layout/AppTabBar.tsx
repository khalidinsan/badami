import { useState, useRef, useEffect, useCallback } from "react";
import { AnimatePresence, motion } from "framer-motion";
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
  Package,
  Plus,
  Pin,
  ChevronLeft,
  ChevronRight,
  Search,
  Sparkles,
  HardDrive,
  ArrowRightToLine,
  CircleX,
  Pencil,
  SquareX,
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
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { AppTile } from "@/components/ui/app-tile";
import type { MenuDef } from "@/components/ui/menu";
import { EASE_LEAVE, EASE_OUT, GLIDE } from "@/components/ui/motion";
import { Tip } from "@/components/ui/tooltip";
import { closeInnerTab, confirmCloseTabs } from "./TabActive";
import { useAppTabStore, type AppTab } from "@/stores/appTabStore";
import { useConfirmStore } from "@/lib/confirm";
import { cn } from "@/lib/utils";
import { isMacOS } from "@/lib/platform";
import { Input } from "@/components/ui/input";
import { Island } from "@/components/layout/Island";
import { NotificationBell } from "@/components/layout/NotificationBell";
import { openPage, tileOf, usePageGroups } from "./pages";
import { TOOLBAR_BUTTON } from "./toolbarButton";

const ICON_MAP: Record<string, React.ComponentType<{ className?: string }>> = {
  House,
  Package,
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

const OPEN_DIALOG =
  '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]';

const scrollBehavior = (): ScrollBehavior =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";

/** Top of the window: the open tabs, what Badami is doing, and search, AI, and notifications. */
export function AppTabBar({ onSearch }: { onSearch: () => void }) {
  const { tabs, activeTabId, setActiveTab, closeTab, closeOtherTabs, closeTabsToRight, closeAllTabs, renameTab, reorderTabs, pinTab, unpinTab } =
    useAppTabStore();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [showScrollLeft, setShowScrollLeft] = useState(false);
  const [showScrollRight, setShowScrollRight] = useState(false);
  const [renamingTabId, setRenamingTabId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");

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

  const startRename = (tab: AppTab) => {
    setRenamingTabId(tab.id);
    setRenameValue(tab.title);
  };

  const handleRenameSubmit = () => {
    if (renamingTabId && renameValue.trim()) {
      renameTab(renamingTabId, renameValue.trim());
    }
    setRenamingTabId(null);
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
  const anyPinned = tabs.some((t) => t.pinned);

  const menuFor = (tab: AppTab, index: number): MenuDef => ({
    header: {
      lead: <AppTile name={tileOf(tab.type)} className="size-8" />,
      title: tab.title,
      subtitle: `${tab.pinned ? "Pinned, tab" : "Tab"} ${index + 1} of ${tabs.length}`,
    },
    tiles: [
      tab.pinned
        ? { label: "Unpin", icon: Pin, checked: true, onSelect: () => unpinTab(tab.id) }
        : { label: "Pin", icon: Pin, onSelect: () => pinTab(tab.id) },
      { label: "Rename", icon: Pencil, takesFocus: true, onSelect: () => startRename(tab) },
    ],
    groups: [
      {
        items: [
          !tab.pinned && {
            label: "Close",
            icon: X,
            // The shortcut closes the open tab
            keys: tab.id === activeTabId ? (isMacOS() ? "⌘W" : "Ctrl+W") : undefined,
            onSelect: () => void closeWhenSafe([tab], () => closeTab(tab.id)),
          },
          {
            label: "Close others",
            icon: SquareX,
            disabled: !tabs.some((t) => t.id !== tab.id && !t.pinned),
            onSelect: () =>
              void closeWhenSafe(tabs.filter((t) => t.id !== tab.id), () => closeOtherTabs(tab.id)),
          },
          {
            label: "Close to the right",
            icon: ArrowRightToLine,
            disabled: !tabs.slice(index + 1).some((t) => !t.pinned),
            onSelect: () =>
              void closeWhenSafe(tabs.slice(index + 1), () => closeTabsToRight(tab.id)),
          },
        ],
      },
    ],
    danger: [
      {
        label: anyPinned ? "Close all but pinned" : "Close all tabs",
        icon: CircleX,
        disabled: tabs.every((t) => t.pinned),
        onSelect: () => void closeWhenSafe(tabs, closeAllTabs),
      },
    ],
  });

  const onAiPage = tabs.some((t) => t.id === activeTabId && t.type === "ai");

  return (
    // Above the backdrop of a drawer, so the tabs stay usable
    <div
      data-tauri-drag-region
      className="relative z-[41] flex h-[52px] shrink-0 items-center gap-1 px-4 select-none"
    >
      <div className="relative flex h-full min-w-0 flex-initial">
        <ScrollButton side="left" shown={showScrollLeft} onClick={() => scrollBy(-150)} />

        {/* Tabs scroll area */}
        <motion.div
          ref={scrollRef}
          layoutScroll
          role="tablist"
          aria-label="Open tabs"
          className="flex h-full min-w-0 flex-initial scroll-px-7 items-center gap-1 overflow-x-auto overflow-y-hidden px-1"
          style={{ scrollbarWidth: "none" }}
        >
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
            <SortableContext items={tabIds} strategy={horizontalListSortingStrategy}>
              <AnimatePresence initial={false} mode="popLayout">
                {tabs.map((tab, index) => (
                  <motion.div
                    key={tab.id}
                    role="presentation"
                    layout="position"
                    // Neighbours glide after closing and pinning. Dragging moves them by itself.
                    layoutDependency={`${tabs.length} ${tabs.filter((t) => t.pinned).length}`}
                    initial={{ opacity: 0, scale: 0.9 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, transition: { duration: 0.12, ease: EASE_LEAVE } }}
                    transition={{ duration: 0.2, ease: EASE_OUT }}
                    className="shrink-0"
                  >
                    <SortableTab
                      tab={tab}
                      isActive={tab.id === activeTabId}
                      isRenaming={renamingTabId === tab.id}
                      renameValue={renameValue}
                      onRenameChange={setRenameValue}
                      onRenameSubmit={handleRenameSubmit}
                      onRenameCancel={() => setRenamingTabId(null)}
                      onClick={() => handleTabClick(tab)}
                      onMouseDown={(e) => handleMouseDown(e, tab.id)}
                      onDoubleClick={() => startRename(tab)}
                      onClose={() => void closeWhenSafe([tab], () => closeTab(tab.id))}
                      menu={() => menuFor(tab, index)}
                    />
                  </motion.div>
                ))}
              </AnimatePresence>
            </SortableContext>
          </DndContext>
        </motion.div>

        <ScrollButton side="right" shown={showScrollRight} onClick={() => scrollBy(150)} />
      </div>

      <NewTabMenu />

      <div data-tauri-drag-region className="h-full min-w-2 flex-1" />
      {/* Gives way before the tabs do, but stays wide enough for its buttons */}
      <div className="flex shrink-[999] justify-center has-[[role=status]>*]:min-w-36 has-[[role=status]_button~*]:min-w-60">
        <Island />
      </div>
      <div data-tauri-drag-region className="h-full min-w-2 flex-1" />

      <div className="flex shrink-0 items-center gap-0.5">
        <Tip label="Search" keys={isMacOS() ? "⌘K" : "Ctrl+K"} side="bottom">
          <button aria-label="Search" onClick={onSearch} className={TOOLBAR_BUTTON}>
            <Search className="size-[18px]" />
          </button>
        </Tip>
        <Tip label="AI Chat" side="bottom">
          <button
            aria-label="AI Chat"
            aria-current={onAiPage ? "page" : undefined}
            onClick={() => useAppTabStore.getState().openPath("/ai")}
            className={cn(TOOLBAR_BUTTON, onAiPage && "bg-blue-soft text-blue-ink")}
          >
            <Sparkles className="size-[18px]" />
          </button>
        </Tip>
        <NotificationBell />
      </div>
    </div>
  );
}

/** Less than this is only the padding at the end */
const SCROLL_SLACK = 6;

function ScrollButton({ side, shown, onClick }: { side: "left" | "right"; shown: boolean; onClick: () => void }) {
  return (
    <AnimatePresence initial={false}>
      {shown && (
        <motion.button
          type="button"
          aria-label={`Scroll tabs ${side}`}
          onClick={onClick}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14 }}
          className={cn(
            "elev-card absolute top-1/2 z-10 grid size-6 -translate-y-1/2 place-items-center rounded-full bg-card text-ink-2 hover:text-foreground",
            side === "left" ? "left-0" : "right-0",
          )}
        >
          {side === "left" ? <ChevronLeft className="size-3.5" /> : <ChevronRight className="size-3.5" />}
        </motion.button>
      )}
    </AnimatePresence>
  );
}

/** Every page, in the groups of the sidebar. Left and Right go to the other column. */
function NewTabMenu() {
  const [work, build, vault, badami] = usePageGroups();
  const switchColumn = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const from = (e.target as HTMLElement).closest<HTMLElement>("[data-column] [data-row]");
    if (!from) return;
    e.preventDefault();
    const other = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-column]")].find((c) => !c.contains(from));
    const y = from.getBoundingClientRect().top;
    const distance = (row: HTMLElement) => Math.abs(row.getBoundingClientRect().top - y);
    [...(other?.querySelectorAll<HTMLElement>("[data-row]") ?? [])]
      .sort((a, b) => distance(a) - distance(b))[0]
      ?.focus();
  };
  return (
    <DropdownMenu>
      <Tip label="New tab" side="bottom">
        <DropdownMenuTrigger asChild>
          <button aria-label="New tab" className={cn(TOOLBAR_BUTTON, "size-8")}>
            <Plus className="size-4" />
          </button>
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent align="start" onKeyDown={switchColumn}>
        <div className="grid grid-cols-[repeat(2,152px)] gap-x-2">
          {[[work, vault], [build, badami]].map((column, i) => (
            <div key={i} data-column="">
              {column.map((group) => (
                <div key={group.label} role="group" aria-label={group.label}>
                  <DropdownMenuLabel>{group.label}</DropdownMenuLabel>
                  {group.items.map((item) => (
                    <DropdownMenuItem
                      key={item.to}
                      icon={<AppTile name={item.tile} className="size-[22px]" />}
                      onSelect={() => openPage(item, true)}
                    >
                      {item.label}
                    </DropdownMenuItem>
                  ))}
                </div>
              ))}
            </div>
          ))}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// ── Sortable Tab Item ─────────────────────────────────────────────

interface SortableTabProps {
  tab: AppTab;
  isActive: boolean;
  isRenaming: boolean;
  renameValue: string;
  onRenameChange: (v: string) => void;
  onRenameSubmit: () => void;
  onRenameCancel: () => void;
  onClick: () => void;
  onMouseDown: (e: React.MouseEvent) => void;
  onDoubleClick: () => void;
  onClose: () => void;
  menu: () => MenuDef;
}

function SortableTab({
  tab,
  isActive,
  isRenaming,
  renameValue,
  onRenameChange,
  onRenameSubmit,
  onRenameCancel,
  onClick,
  onMouseDown,
  onDoubleClick,
  onClose,
  menu,
}: SortableTabProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: tab.id,
  });

  const style = {
    transform: CSS.Transform.toString(
      transform && { ...transform, ...(isDragging && { scaleX: 1.03, scaleY: 1.03 }) },
    ),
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
      const all = [...e.currentTarget.closest("[role=tablist]")!.querySelectorAll<HTMLElement>("[role=tab]")];
      all[all.indexOf(e.currentTarget) + (e.key === "ArrowLeft" ? -1 : 1)]?.focus();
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
            "group relative flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[13px] font-medium transition-[background-color,color,box-shadow] duration-150 outline-none select-none focus-visible:ring-2 focus-visible:ring-ring/50",
            isActive
              ? "text-foreground"
              : "text-ink-2 hover:bg-card/60 hover:text-foreground",
            isDragging && "z-50 elev-raised bg-card",
          )}
        >
          {isActive && !isDragging && (
            <motion.span
              layoutId="tab-selection"
              // Never on a plain re-render, such as another tab closing
              layoutDependency={0}
              transition={GLIDE}
              className="elev-card absolute inset-0 rounded-full bg-card"
            />
          )}
          {tab.pinned && <Pin className="motion-mark relative size-3 shrink-0 -rotate-45 text-muted-foreground" />}
          <IconComp className={cn("relative size-3.5 shrink-0", isActive ? "text-primary" : "opacity-80")} />

          {isRenaming ? (
            <Input
              aria-label="Tab name"
              value={renameValue}
              onChange={(e) => onRenameChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") onRenameSubmit();
                if (e.key === "Escape") onRenameCancel();
                e.stopPropagation();
              }}
              onBlur={onRenameSubmit}
              onFocus={(e) => e.currentTarget.select()}
              className="relative h-6 w-[110px] rounded-lg px-1.5 text-[13px] md:text-[13px]"
              autoFocus
              onClick={(e) => e.stopPropagation()}
            />
          ) : (
            <span className="relative max-w-[120px] truncate">{tab.title}</span>
          )}

          {!tab.pinned && !isRenaming && (
            <button
              aria-label={`Close ${tab.title}`}
              className="relative -mr-1 grid size-4 shrink-0 place-items-center rounded-full opacity-0 transition-opacity hover:bg-track focus-visible:opacity-100 group-hover:opacity-70 group-focus-visible:opacity-70"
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
      <ContextMenuContent menu={menu} />
    </ContextMenu>
  );
}
