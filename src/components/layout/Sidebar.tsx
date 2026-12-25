import { useCanGoBack, useRouter } from "@tanstack/react-router";
import {
  FolderKanban,
  CheckSquare,
  CalendarDays,
  Settings,
  ChevronLeft,
  ChevronRight,
  StickyNote,
  ArrowLeft,
  Server,
  KeyRound,
  Globe,
  BarChart3,
  Info,
  Database,
  Bot,
  HardDrive,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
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
import { Separator } from "@/components/ui/separator";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import sidebarPattern from "@/assets/sidebar-pattern.svg";
import { useCredentialStore } from "@/stores/credentialStore";
import { useServerSessionStore } from "@/stores/serverSessionStore";
import { getExpiryBadgeCount } from "@/hooks/useExpiryCheck";
import { SyncStatusIndicator } from "@/components/sync/SyncStatusIndicator";
import { useAppTabStore, type AppTabType } from "@/stores/appTabStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { useAppUpdater } from "@/hooks/useAppUpdater";
import * as settingsQueries from "@/db/queries/settings";
import { toastError } from "@/lib/errors";
import { isMacOS } from "@/lib/platform";
import { LOCAL_DEV_ENABLED_SETTING_KEY } from "@/types/localDev";

interface NavItem {
  to: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  iconName: string;
  tabType: AppTabType;
  /** When true, only show on macOS (Local Dev stack). */
  macOnly?: boolean;
}

const navItems: NavItem[] = [
  { to: "/planning", label: "Planning", icon: CalendarDays, iconName: "CalendarDays", tabType: "planning" },
  { to: "/projects", label: "Projects", icon: FolderKanban, iconName: "FolderKanban", tabType: "projects" },
  { to: "/tasks", label: "Tasks", icon: CheckSquare, iconName: "CheckSquare", tabType: "tasks" },
  { to: "/servers", label: "Servers", icon: Server, iconName: "Server", tabType: "servers" },
  // Local stack (macOS) — distinct from remote Servers above
  { to: "/local-dev", label: "Local Dev", icon: HardDrive, iconName: "HardDrive", tabType: "local-dev", macOnly: true },
  { to: "/credentials", label: "Credentials", icon: KeyRound, iconName: "KeyRound", tabType: "credentials" },
  { to: "/api", label: "API", icon: Globe, iconName: "Globe", tabType: "api" },
  { to: "/database", label: "Database", icon: Database, iconName: "Database", tabType: "database" },
  { to: "/ai", label: "AI Chat", icon: Bot, iconName: "Bot", tabType: "ai" },
];

const bottomItems: NavItem[] = [
  { to: "/stats", label: "Statistics", icon: BarChart3, iconName: "BarChart3", tabType: "stats" },
  { to: "/settings", label: "Settings", icon: Settings, iconName: "Settings", tabType: "settings" },
  { to: "/about", label: "About", icon: Info, iconName: "Info", tabType: "about" },
];

const ITEM_CLASS =
  "relative flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors";

function openItem(item: NavItem, inNewTab: boolean) {
  useAppTabStore
    .getState()
    .openTab(
      { type: item.tabType, title: item.label, icon: item.iconName, route: item.to },
      inNewTab,
    );
}

async function openTodayWindow() {
  try {
    const existing = await WebviewWindow.getByLabel("today");
    if (existing) {
      await existing.show();
      await existing.unminimize();
      await existing.setFocus();
      return;
    }

    const { getSetting } = useSettingsStore.getState();
    // Written by the Today window, so this window's settings store doesn't have it.
    const savedGeometry = await settingsQueries.getSetting("today_window_geometry");
    let geometry: { x?: number; y?: number; width?: number; height?: number } = {};
    try {
      geometry = JSON.parse(savedGeometry ?? "{}");
    } catch {
      // Unreadable: open at the default size, in the center.
    }

    const win = new WebviewWindow("today", {
      url: "/today",
      title: "Today — Badami",
      width: geometry.width ?? 300,
      height: geometry.height ?? 480,
      minWidth: 260,
      minHeight: 360,
      x: geometry.x,
      y: geometry.y,
      decorations: false,
      transparent: false,
      alwaysOnTop: getSetting("today_window_always_on_top", "true") === "true",
      resizable: true,
      center: geometry.x === undefined,
    });
    void win.once("tauri://error", (event) =>
      toastError("Couldn't open the Today window", event.payload),
    );
  } catch (err) {
    toastError("Couldn't open the Today window", err);
  }
}

interface NavLinkProps {
  item: NavItem;
  isActive: boolean;
  collapsed: boolean;
  badge?: { count: number; label: string; className: string };
}

function NavLink({ item, isActive, collapsed, badge }: NavLinkProps) {
  const link = (
    <a
      href={item.to}
      aria-label={collapsed ? item.label : undefined}
      aria-current={isActive ? "page" : undefined}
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
        ITEM_CLASS,
        isActive
          ? "bg-white/20 text-white shadow-sm backdrop-blur-sm"
          : "text-white/70 hover:bg-white/10 hover:text-white",
        collapsed && "justify-center px-0",
      )}
    >
      <item.icon className="h-5 w-5 shrink-0" />
      {!collapsed && <span className="flex-1 truncate">{item.label}</span>}
      {badge && badge.count > 0 && (
        <span
          title={badge.label}
          aria-label={badge.label}
          className={cn(
            "flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-bold text-white",
            badge.className,
            collapsed && "absolute right-1 top-0.5",
          )}
        >
          {badge.count}
        </span>
      )}
    </a>
  );

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div>
          {collapsed ? (
            <Tooltip>
              <TooltipTrigger asChild>{link}</TooltipTrigger>
              <TooltipContent side="right">{item.label}</TooltipContent>
            </Tooltip>
          ) : (
            link
          )}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onClick={() => openItem(item, true)}>Open in New Tab</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

interface SidebarProps {
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
}

export function Sidebar({ collapsed, onCollapsedChange }: SidebarProps) {
  const activeTab = useAppTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId));
  const currentPath = activeTab?.route ?? "/planning";
  const router = useRouter();
  const canGoBack = useCanGoBack();
  const credentials = useCredentialStore((s) => s.credentials);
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

  const expiryCount = getExpiryBadgeCount(credentials);
  const sessionCount = useServerSessionStore((s) => s.tabs.length);
  const updateWaiting = useAppUpdater((s) => s.status === "available" || s.status === "ready");

  const badges: Record<string, NavLinkProps["badge"]> = {
    "/credentials": {
      count: expiryCount,
      label: `${expiryCount} expired or expiring soon`,
      className: "bg-red-500",
    },
    "/servers": {
      count: sessionCount,
      label: `${sessionCount} open session${sessionCount === 1 ? "" : "s"}`,
      className: "bg-green-600",
    },
    "/settings": {
      count: updateWaiting ? 1 : 0,
      label: "Update available",
      className: "bg-red-500",
    },
  };

  return (
    <aside
      className={cn(
        "relative flex flex-col overflow-hidden transition-all duration-200",
        "bg-[#007AFF]",
        collapsed ? "w-[78px]" : "w-56",
      )}
    >
      {/* Abstract pattern overlay */}
      <img
        src={sidebarPattern}
        alt=""
        className="pointer-events-none absolute inset-0 h-full w-full object-cover"
        aria-hidden="true"
      />

      {/* Content */}
      <div className="relative z-10 flex min-h-0 flex-1 flex-col">
        {/* Traffic light zone — drag region, leaves space for macOS native buttons */}
        <div
          className="h-[28px] shrink-0 select-none"
          data-tauri-drag-region
        />

        {/* Header: logo + collapse toggle */}
        <div className="flex shrink-0 items-center justify-between px-3 pb-3">
          {!collapsed && (
            <img
              src="/logo-white.png"
              alt="Badami"
              className="h-7 w-auto object-contain"
              draggable={false}
            />
          )}
          {collapsed && (
            <img
              src="/icon-white.png"
              alt="Badami"
              className="h-7 w-7 object-contain"
              draggable={false}
            />
          )}
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 shrink-0 text-white/70 hover:bg-white/10 hover:text-white"
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-expanded={!collapsed}
            onClick={() => onCollapsedChange(!collapsed)}
          >
            {collapsed ? (
              <ChevronRight className="h-4 w-4" />
            ) : (
              <ChevronLeft className="h-4 w-4" />
            )}
          </Button>
        </div>

        <div className={cn("flex shrink-0 px-3 pb-3", collapsed && "justify-center")}>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                aria-label="Go back"
                disabled={!canGoBack}
                onClick={() => router.history.back()}
                className="flex h-7 w-7 items-center justify-center rounded-md text-white/60 transition-colors hover:bg-white/10 hover:text-white disabled:pointer-events-none disabled:opacity-40"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right">Go back</TooltipContent>
          </Tooltip>
        </div>

        <Separator className="bg-white/15" />

        {/* Main nav */}
        <nav
          aria-label="Pages"
          className="min-h-0 flex-1 space-y-0.5 overflow-y-auto overflow-x-hidden px-2 py-3"
        >
          {navItems
            .filter((item) => !item.macOnly || macOk)
            .map((item) => (
              <NavLink
                key={item.to}
                item={item}
                isActive={currentPath.startsWith(item.to)}
                collapsed={collapsed}
                badge={badges[item.to]}
              />
            ))}
        </nav>

        {/* Bottom nav */}
        <div className="shrink-0 space-y-0.5 px-2 pb-3">
          <Separator className="mb-2 bg-white/15" />

          <SyncStatusIndicator collapsed={collapsed} />

          <Tooltip>
            <TooltipTrigger asChild>
              <button
                aria-label="Open the Today window"
                onClick={() => void openTodayWindow()}
                className={cn(
                  ITEM_CLASS,
                  "text-white/70 hover:bg-white/10 hover:text-white",
                  collapsed && "justify-center px-0",
                )}
              >
                <StickyNote className="h-5 w-5 shrink-0" />
                {!collapsed && <span>Today</span>}
              </button>
            </TooltipTrigger>
            {collapsed && <TooltipContent side="right">Today</TooltipContent>}
          </Tooltip>

          {bottomItems.map((item) => (
            <NavLink
              key={item.to}
              item={item}
              isActive={currentPath.startsWith(item.to)}
              collapsed={collapsed}
              badge={badges[item.to]}
            />
          ))}
        </div>
      </div>
    </aside>
  );
}
