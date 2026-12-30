import { useEffect, useRef, type ComponentProps, type ReactNode } from "react";
import { useCanGoBack, useRouter } from "@tanstack/react-router";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowLeft, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { cn } from "@/lib/utils";
import { AppLogo } from "@/components/ui/app-logo";
import { AppTile, type TileName } from "@/components/ui/app-tile";
import type { StatusTone } from "@/components/ui/status-pill";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { useOpenNow, type OpenThing } from "@/components/home/useOpenNow";
import { useCredentialStore } from "@/stores/credentialStore";
import { useServerSessionStore } from "@/stores/serverSessionStore";
import { useTaskStore } from "@/stores/taskStore";
import { getExpiryBadgeCount } from "@/hooks/useExpiryCheck";
import { useToday } from "@/hooks/useToday";
import { SyncStatusIndicator } from "@/components/sync/SyncStatusIndicator";
import { useAppTabStore, type AppTabType } from "@/stores/appTabStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { useAppUpdater } from "@/hooks/useAppUpdater";
import { useDataChanged } from "@/lib/dataEvents";
import { isMacOS } from "@/lib/platform";
import { openTodayWindow } from "@/lib/todayWindow";
import { LOCAL_DEV_ENABLED_SETTING_KEY } from "@/types/localDev";

interface NavItem {
  to: string;
  label: string;
  /** Icon of the app tab */
  iconName: string;
  tabType: AppTabType;
  /** Glass icon of the module */
  tile: TileName;
  /** When true, only show on macOS (Local Dev stack). */
  macOnly?: boolean;
}

const NAV_GROUPS: NavItem[][] = [
  [
    { to: "/home", label: "Home", iconName: "House", tabType: "home", tile: "home" },
    { to: "/planning", label: "Planning", iconName: "CalendarDays", tabType: "planning", tile: "planning" },
    { to: "/tasks", label: "Tasks", iconName: "CheckSquare", tabType: "tasks", tile: "tasks" },
    { to: "/projects", label: "Projects", iconName: "FolderKanban", tabType: "projects", tile: "projects" },
  ],
  [
    { to: "/servers", label: "Servers", iconName: "Server", tabType: "servers", tile: "servers" },
    { to: "/database", label: "Database", iconName: "Database", tabType: "database", tile: "database" },
    { to: "/api", label: "API", iconName: "Globe", tabType: "api", tile: "api" },
    // Local stack (macOS), distinct from remote Servers above
    { to: "/local-dev", label: "Local Dev", iconName: "HardDrive", tabType: "local-dev", tile: "localdev", macOnly: true },
  ],
  [
    { to: "/credentials", label: "Credentials", iconName: "KeyRound", tabType: "credentials", tile: "credentials" },
    { to: "/ai", label: "AI Chat", iconName: "Bot", tabType: "ai", tile: "ai" },
  ],
];

const BOTTOM_ITEMS: NavItem[] = [
  { to: "/stats", label: "Statistics", iconName: "BarChart3", tabType: "stats", tile: "stats" },
  { to: "/settings", label: "Settings", iconName: "Settings", tabType: "settings", tile: "settings" },
  { to: "/about", label: "About", iconName: "Info", tabType: "about", tile: "about" },
];

// Lower rows in a short window, so more of the menu fits
const ROW =
  "relative flex h-9 w-full items-center gap-2.5 rounded-xl px-[7.5px] text-left text-sm transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring/50 [@media(max-height:560px)]:h-8";
const QUIET_ROW = "text-ink-2 hover:bg-card/50 hover:text-foreground";

const TONE_DOT: Record<StatusTone, string> = {
  ok: "bg-success",
  working: "bg-primary",
  slow: "bg-warning",
  failed: "bg-danger",
  idle: "border-[1.5px] border-muted-foreground",
  new: "bg-almond",
};

function openItem(item: NavItem, inNewTab: boolean) {
  useAppTabStore
    .getState()
    .openTab(
      { type: item.tabType, title: item.label, icon: item.iconName, route: item.to },
      inNewTab,
    );
}

/** Slides from the previous selection to the new one. */
function Selection() {
  return (
    <motion.span
      layoutId="sidebar-selection"
      // Never on a plain re-render, such as collapsing the sidebar
      layoutDependency={0}
      transition={{ type: "spring", stiffness: 420, damping: 34 }}
      className="elev-card absolute inset-0 rounded-xl bg-card"
    />
  );
}

function Tile({ name }: { name: TileName }) {
  return <AppTile name={name} className="relative size-[27px]" />;
}

/** Name beside the icon when there is no room for it */
function Hint({ label, show, children }: { label: string; show: boolean; children: ReactNode }) {
  if (!show) return children;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}

interface NavLinkProps {
  item: NavItem;
  isActive: boolean;
  collapsed: boolean;
  badge?: { count: number; label: string; attention?: boolean };
}

function NavLink({ item, isActive, collapsed, badge }: NavLinkProps) {
  const ref = useRef<HTMLDivElement>(null);
  // In a low window the open page can be outside the visible part of the menu,
  // also after the sidebar collapses, which makes its header higher
  useEffect(() => {
    if (isActive) ref.current?.scrollIntoView({ block: "nearest" });
  }, [isActive, collapsed]);

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div ref={ref} className="scroll-my-3">
          <Hint label={item.label} show={collapsed}>
            <a
              href={item.to}
              aria-label={collapsed ? item.label : undefined}
              aria-current={isActive ? "page" : undefined}
              draggable={false}
              onClick={(e) => {
                e.preventDefault();
                openItem(item, isMacOS() ? e.metaKey : e.ctrlKey);
              }}
              onAuxClick={(e) => {
                if (e.button !== 1) return;
                e.preventDefault();
                openItem(item, true);
              }}
              className={cn(
                ROW,
                isActive ? "font-semibold text-foreground" : QUIET_ROW,
                collapsed && "justify-center px-0",
              )}
            >
              {isActive && <Selection />}
              <Tile name={item.tile} />
              {!collapsed && <span className="relative flex-1 truncate">{item.label}</span>}
              {badge && badge.count > 0 && (
                <span
                  title={badge.label}
                  aria-label={badge.label}
                  className={cn(
                    "relative grid h-[18px] min-w-[18px] place-items-center rounded-full px-1.5 text-[11px] font-semibold tabular-nums",
                    badge.attention ? "bg-almond-soft text-almond-ink" : "bg-track text-ink-2",
                    collapsed && "absolute top-0 right-0.5 h-4 min-w-4 px-1",
                  )}
                >
                  {badge.count}
                </span>
              )}
            </a>
          </Hint>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onClick={() => openItem(item, true)}>Open in new tab</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

function OpenNow({ things, collapsed }: { things: OpenThing[]; collapsed: boolean }) {
  return (
    <AnimatePresence initial={false}>
      {things.length > 0 && (
        <motion.section
          key="open-now"
          aria-label="Open now"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          className="pt-1"
        >
          {!collapsed && (
            <h2 className="px-2 pb-1 text-[11px] font-semibold text-muted-foreground">Open now</h2>
          )}
          {things.map((thing) => (
            <Hint key={thing.id} label={`${thing.title}, ${thing.status.toLowerCase()}`} show={collapsed}>
              <button
                type="button"
                aria-label={`${thing.title}, ${thing.status.toLowerCase()}`}
                aria-current={thing.isShown || undefined}
                title={collapsed ? undefined : `${thing.detail}. ${thing.status}`}
                onClick={thing.open}
                className={cn(
                  ROW,
                  "h-[30px] text-[13px] [@media(max-height:560px)]:h-[30px]",
                  thing.isShown ? "bg-card/60 font-semibold text-foreground" : QUIET_ROW,
                  collapsed ? "justify-center px-0" : "gap-[15px] pr-2.5 pl-[13px]",
                )}
              >
                <thing.icon className="size-4 shrink-0" />
                {!collapsed && <span className="flex-1 truncate">{thing.title}</span>}
                <span
                  className={cn(
                    "size-2 shrink-0 rounded-full transition-colors duration-300",
                    TONE_DOT[thing.tone],
                    collapsed && "absolute top-1 right-3",
                  )}
                />
              </button>
            </Hint>
          ))}
        </motion.section>
      )}
    </AnimatePresence>
  );
}

function HeaderButton({ className, ...props }: ComponentProps<"button">) {
  return (
    <button
      type="button"
      className={cn(
        "grid size-7 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors outline-none hover:bg-card/70 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-4",
        className,
      )}
      {...props}
    />
  );
}

/** Open tasks that need doing by today */
function useDueCount() {
  const today = useToday();
  const { today: dueToday, overdue } = useTaskStore((s) => s.smartListCounts);
  useEffect(() => {
    void useTaskStore.getState().loadSmartListCounts();
  }, [today]);
  useDataChanged(["tasks"], () => void useTaskStore.getState().loadSmartListCounts());
  return dueToday + overdue;
}

interface SidebarProps {
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
}

export function Sidebar({ collapsed, onCollapsedChange }: SidebarProps) {
  const activeTab = useAppTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId));
  const currentPath = activeTab?.route ?? "/home";
  const router = useRouter();
  const canGoBack = useCanGoBack();
  const expiryDates = useCredentialStore((s) => s.expiryDates);
  /**
   * Feature flag. Fallback to `true` so a user without the row (very first
   * run before migration 021 lands) still sees the Local Dev entry on macOS.
   * The flag is stored only in `settings`, never in `local_dev_settings`
   * (Key Decision 25).
   */
  const localDevEnabled = useSettingsStore(
    (s) => (s.settings[LOCAL_DEV_ENABLED_SETTING_KEY] ?? "true") !== "false",
  );
  const macOk = isMacOS() && localDevEnabled;

  const openNow = useOpenNow();
  const dueCount = useDueCount();
  const expiryCount = getExpiryBadgeCount(expiryDates);
  const sessionCount = useServerSessionStore((s) => s.tabs.length);
  const updateWaiting = useAppUpdater((s) => s.status === "available" || s.status === "ready");

  const badges: Record<string, NavLinkProps["badge"]> = {
    "/tasks": {
      count: dueCount,
      label: `${dueCount} task${dueCount === 1 ? "" : "s"} due today or overdue`,
    },
    "/credentials": {
      count: expiryCount,
      label: `${expiryCount} expired or expiring soon`,
      attention: true,
    },
    "/servers": {
      count: sessionCount,
      label: `${sessionCount} open session${sessionCount === 1 ? "" : "s"}`,
    },
    "/settings": {
      count: updateWaiting ? 1 : 0,
      label: "Update available",
      attention: true,
    },
  };

  const renderItem = (item: NavItem) => (
    <NavLink
      key={item.to}
      item={item}
      isActive={currentPath.startsWith(item.to)}
      collapsed={collapsed}
      badge={badges[item.to]}
    />
  );

  return (
    <aside
      className={cn(
        "glass-sidebar flex shrink-0 flex-col overflow-hidden transition-[width] duration-200 ease-out",
        collapsed ? "w-[78px]" : "w-[228px]",
      )}
    >
      {/* Drag region. On macOS it leaves space for the traffic lights. */}
      <div
        className={cn("shrink-0 select-none", isMacOS() ? "h-[34px]" : "h-3")}
        data-tauri-drag-region
      />

      <div
        data-tauri-drag-region
        className={cn(
          "flex shrink-0 items-center pt-1.5 pr-3 pb-4 pl-[18px] select-none [@media(max-height:560px)]:pt-0 [@media(max-height:560px)]:pb-2",
          collapsed && "flex-col gap-1.5 px-0 pb-2",
        )}
      >
        <AppLogo
          name={!collapsed}
          className={cn("pointer-events-none", !collapsed && "flex-1")}
        />
        <div className="flex items-center">
          <Tooltip>
            <TooltipTrigger asChild>
              <HeaderButton
                aria-label="Go back"
                disabled={!canGoBack}
                onClick={() => router.history.back()}
              >
                <ArrowLeft />
              </HeaderButton>
            </TooltipTrigger>
            <TooltipContent side="bottom">Go back</TooltipContent>
          </Tooltip>
          <HeaderButton
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-expanded={!collapsed}
            onClick={() => onCollapsedChange(!collapsed)}
          >
            {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
          </HeaderButton>
        </div>
      </div>

      {/* Main nav */}
      <motion.nav
        layoutScroll
        aria-label="Pages"
        className="sidebar-scroll min-h-0 flex-1 space-y-2.5 overflow-x-hidden px-3 pt-1 pb-3 [mask-image:linear-gradient(to_top,transparent,black_12px)]"
      >
        {NAV_GROUPS.map((group, i) => (
          <div key={i} className="space-y-0.5">
            {group.filter((item) => !item.macOnly || macOk).map(renderItem)}
          </div>
        ))}
        <OpenNow things={openNow} collapsed={collapsed} />
      </motion.nav>

      {/* Bottom nav */}
      <div className="shrink-0 space-y-0.5 border-t border-border px-3 pt-2 pb-2.5">
        <Hint label="Today window" show={collapsed}>
          <button
            type="button"
            aria-label="Open the Today window"
            onClick={() => void openTodayWindow()}
            className={cn(ROW, QUIET_ROW, collapsed && "justify-center px-0")}
          >
            <Tile name="today" />
            {!collapsed && <span className="truncate">Today window</span>}
          </button>
        </Hint>
        {BOTTOM_ITEMS.map(renderItem)}
        <SyncStatusIndicator collapsed={collapsed} />
      </div>
    </aside>
  );
}
