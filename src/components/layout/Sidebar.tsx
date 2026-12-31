import { useEffect, useRef, type ComponentProps, type ReactElement } from "react";
import { useCanGoBack, useRouter } from "@tanstack/react-router";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowLeft, ArrowRight, PanelLeftClose, HardDrive, PanelLeftOpen, Square, SquarePlus, Unplug } from "lucide-react";
import { cn } from "@/lib/utils";
import { AppLogo } from "@/components/ui/app-logo";
import { AppTile, type TileName } from "@/components/ui/app-tile";
import type { StatusTone } from "@/components/ui/status-pill";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import type { MenuDef } from "@/components/ui/menu";
import { Collapse, GLIDE, ListRow, RollingNumber } from "@/components/ui/motion";
import { Plate, type Tone } from "@/components/ui/plate";
import { Tip } from "@/components/ui/tooltip";
import { useStackHealth } from "@/components/local-dev/serviceView";
import { useOpenNow, type OpenThing } from "@/components/home/useOpenNow";
import { useCredentialStore } from "@/stores/credentialStore";
import { disconnectDatabase } from "@/hooks/useDbConnection";
import { useDbStore } from "@/stores/dbStore";
import { useLocalDevStore } from "@/stores/localDevStore";
import { useServerSessionStore } from "@/stores/serverSessionStore";
import { useTaskStore } from "@/stores/taskStore";
import { getExpiryBadgeCount } from "@/hooks/useExpiryCheck";
import { useShelfCount } from "@/hooks/useShelf";
import { useToday } from "@/hooks/useToday";
import { SyncStatusIndicator } from "@/components/sync/SyncStatusIndicator";
import { useAppTabStore } from "@/stores/appTabStore";
import { useAppUpdater } from "@/hooks/useAppUpdater";
import { useDataChanged } from "@/lib/dataEvents";
import { isMacOS } from "@/lib/platform";
import { openTodayWindow } from "@/lib/todayWindow";
import { openPage, useHasLocalDev, usePageGroups, type NavItem } from "./pages";

// Lower rows in a short window, so more of the menu fits
const ROW =
  "relative flex h-9 w-full items-center gap-2.5 rounded-xl text-left text-sm transition-[color,background-color,padding,scale] duration-200 ease-out outline-none focus-visible:ring-2 focus-visible:ring-ring/50 [@media(max-height:560px)]:h-8";
const QUIET_ROW = "text-ink-2 hover:bg-card/50 hover:text-foreground";

const BADGE_TONE = { almond: "bg-almond-soft text-almond-ink", blue: "bg-blue-soft text-blue-ink" };

const TONE_DOT: Record<StatusTone, string> = {
  ok: "bg-success",
  working: "bg-primary",
  slow: "bg-warning",
  failed: "bg-danger",
  idle: "border-[1.5px] border-muted-foreground",
  new: "bg-almond",
};

const TONE_PLATE: Record<StatusTone, Tone> = {
  ok: "success",
  working: "blue",
  slow: "warning",
  failed: "danger",
  idle: "neutral",
  new: "almond",
};

/** Slides from the previous selection to the new one. */
function Selection() {
  return (
    <motion.span
      layoutId="sidebar-selection"
      // Never on a plain re-render, such as collapsing the sidebar
      layoutDependency={0}
      transition={GLIDE}
      className="elev-card absolute inset-0 rounded-xl bg-card"
    />
  );
}

function Tile({ name }: { name: TileName }) {
  return <AppTile name={name} className="relative size-[27px]" />;
}

/** Name beside the icon when there is no room for it */
function Hint({ label, show, children }: { label: string; show: boolean; children: ReactElement }) {
  return show ? <Tip label={label} side="right">{children}</Tip> : children;
}

/** Stays where it is and fades while the width of the sidebar moves */
function RowLabel({ collapsed, left, children }: { collapsed: boolean; left: string; children: string }) {
  return (
    <span
      aria-hidden={collapsed || undefined}
      className={cn(
        "truncate transition-opacity duration-150",
        collapsed ? `pointer-events-none absolute w-28 opacity-0 ${left}` : "relative flex-1",
      )}
    >
      {children}
    </span>
  );
}

interface NavLinkProps {
  item: NavItem;
  isActive: boolean;
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
  badge?: { count: number; label: string; tone?: "almond" | "blue" };
}

function NavLink({ item, isActive, collapsed, onCollapsedChange, badge }: NavLinkProps) {
  const ref = useRef<HTMLDivElement>(null);
  // In a low window the open page can be outside the visible part of the menu,
  // also after the sidebar collapses, which makes its header higher
  useEffect(() => {
    if (isActive) ref.current?.scrollIntoView({ block: "nearest" });
  }, [isActive, collapsed]);

  const badgeLabel = badge && badge.count > 0 ? badge.label : undefined;
  const menu = (): MenuDef => ({
    header: {
      lead: <AppTile name={item.tile} className="size-8" />,
      title: item.label,
      subtitle: badgeLabel,
    },
    groups: [
      {
        items: [
          { label: "Open", icon: ArrowRight, onSelect: () => openPage(item, false) },
          { label: "Open in new tab", icon: SquarePlus, onSelect: () => openPage(item, true) },
        ],
      },
      {
        items: [
          {
            label: collapsed ? "Expand sidebar" : "Collapse sidebar",
            icon: collapsed ? PanelLeftOpen : PanelLeftClose,
            onSelect: () => onCollapsedChange(!collapsed),
          },
        ],
      },
    ],
  });

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div ref={ref} className="scroll-my-3">
          <Hint label={badgeLabel ? `${item.label}, ${badgeLabel}` : item.label} show={collapsed}>
            <a
              href={item.to}
              aria-label={collapsed ? item.label : undefined}
              aria-current={isActive ? "page" : undefined}
              draggable={false}
              onClick={(e) => {
                e.preventDefault();
                openPage(item, isMacOS() ? e.metaKey : e.ctrlKey);
              }}
              onAuxClick={(e) => {
                if (e.button !== 1) return;
                e.preventDefault();
                openPage(item, true);
              }}
              className={cn(
                ROW,
                isActive ? "font-semibold text-foreground" : QUIET_ROW,
                collapsed ? "px-[13.5px]" : "px-[7.5px]",
              )}
            >
              {isActive && <Selection />}
              <Tile name={item.tile} />
              <RowLabel collapsed={collapsed} left="left-[44.5px]">{item.label}</RowLabel>
              {badge && badge.count > 0 && (
                <span
                  aria-label={badge.label}
                  className={cn(
                    "relative grid h-[18px] min-w-[18px] place-items-center rounded-full px-1.5 text-[11px] font-semibold tabular-nums",
                    badge.tone ? BADGE_TONE[badge.tone] : "bg-track text-ink-2",
                    collapsed && "absolute top-0 right-0.5 h-4 min-w-4 px-1",
                  )}
                >
                  <RollingNumber value={badge.count} />
                </span>
              )}
            </a>
          </Hint>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent menu={menu} />
    </ContextMenu>
  );
}

interface OpenRow extends OpenThing {
  close: { label: string; run: () => void } | null;
}

/** Ends a session or a connection the way its page does, with the same questions. */
function closeOf(thing: OpenThing): OpenRow["close"] {
  const [kind, id] = thing.id.split(/:(.*)/);
  if (kind === "server") {
    return { label: "Disconnect", run: () => void useServerSessionStore.getState().closeTab(id) };
  }
  const connection = useDbStore.getState().connections.find((c) => c.id === id);
  return connection ? { label: "Disconnect", run: () => void disconnectDatabase(connection) } : null;
}

/** The local web services, while any of them runs */
function useLocalDevRow(): OpenRow | null {
  const enabled = useHasLocalDev();
  const { running, alive, off } = useStackHealth();
  const isShown = useAppTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId)?.type === "local-dev");
  // The supervisor reports changes by itself. This is for what ran before.
  useEffect(() => {
    if (enabled) void useLocalDevStore.getState().refreshStatus();
  }, [enabled]);
  if (!enabled || !alive) return null;
  return {
    id: "local-dev",
    title: "Local Dev",
    detail: `${running} ${running === 1 ? "service" : "services"}`,
    icon: HardDrive,
    tile: "localdev",
    tone: off.length > 0 ? "slow" : "ok",
    status: off.length > 0 ? "Partly running" : "Running",
    isShown,
    open: () => useAppTabStore.getState().openPath("/local-dev"),
    close: { label: "Stop services", run: () => void useLocalDevStore.getState().stopStack() },
  };
}

const openMenu = (thing: OpenRow): MenuDef => ({
  header: {
    lead: thing.id === "local-dev"
      ? <AppTile name="localdev" className="size-8" />
      : <Plate icon={thing.icon} tone={TONE_PLATE[thing.tone]} />,
    title: thing.title,
    subtitle: `${thing.detail}, ${thing.status.toLowerCase()}`,
  },
  groups: [{ items: [{ label: "Show", icon: ArrowRight, onSelect: thing.open }] }],
  danger: [
    thing.close && {
      label: thing.close.label,
      icon: thing.id === "local-dev" ? Square : Unplug,
      onSelect: thing.close.run,
    },
  ],
});

function OpenNow({ things, collapsed }: { things: OpenThing[]; collapsed: boolean }) {
  const localDev = useLocalDevRow();
  const rows: OpenRow[] = things.map((thing) => ({ ...thing, close: closeOf(thing) }));
  if (localDev) rows.push(localDev);
  return (
    <section aria-label="Open now" className="pt-1">
      <Collapse open={rows.length > 0 && !collapsed}>
        <h2 className="px-2 pb-1 text-[11px] font-semibold text-muted-foreground">Open now</h2>
      </Collapse>
      <AnimatePresence initial={false}>
        {rows.map((thing) => (
          <ListRow key={thing.id}>
            <ContextMenu>
              <ContextMenuTrigger asChild>
                <div>
                  <Hint label={`${thing.title}, ${thing.status.toLowerCase()}`} show>
                    <button
                      type="button"
                      aria-label={`${thing.title}, ${thing.status.toLowerCase()}`}
                      aria-current={thing.isShown || undefined}
                      onClick={thing.open}
                      className={cn(
                        ROW,
                        "h-[30px] gap-[15px] text-[13px] [@media(max-height:560px)]:h-[30px]",
                        thing.isShown ? "bg-card/60 font-semibold text-foreground" : QUIET_ROW,
                        collapsed ? "px-[19px]" : "pr-2.5 pl-[13px]",
                      )}
                    >
                      <thing.icon className="size-4 shrink-0" />
                      <RowLabel collapsed={collapsed} left="left-[50px]">{thing.title}</RowLabel>
                      <span
                        className={cn(
                          "size-2 shrink-0 rounded-full transition-colors duration-300",
                          TONE_DOT[thing.tone],
                          collapsed && "absolute top-1 right-3",
                        )}
                      />
                    </button>
                  </Hint>
                </div>
              </ContextMenuTrigger>
              <ContextMenuContent menu={() => openMenu(thing)} />
            </ContextMenu>
          </ListRow>
        ))}
      </AnimatePresence>
    </section>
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
  const groups = usePageGroups();
  const openNow = useOpenNow();
  const dueCount = useDueCount();
  const shelfCount = useShelfCount();
  const expiryCount = getExpiryBadgeCount(expiryDates);
  const sessionCount = useServerSessionStore((s) => s.tabs.length);
  const updateWaiting = useAppUpdater((s) => s.status === "available" || s.status === "ready");

  const badges: Record<string, NavLinkProps["badge"]> = {
    "/shelf": {
      count: shelfCount,
      label: `${shelfCount} thing${shelfCount === 1 ? "" : "s"} to sort`,
      tone: "blue",
    },
    "/tasks": {
      count: dueCount,
      label: `${dueCount} task${dueCount === 1 ? "" : "s"} due today or overdue`,
    },
    "/credentials": {
      count: expiryCount,
      label: `${expiryCount} expired or expiring soon`,
      tone: "almond",
    },
    "/servers": {
      count: sessionCount,
      label: `${sessionCount} open session${sessionCount === 1 ? "" : "s"}`,
    },
    "/settings": {
      count: updateWaiting ? 1 : 0,
      label: "Update available",
      tone: "almond",
    },
  };

  const renderItem = (item: NavItem) => (
    <NavLink
      key={item.to}
      item={item}
      isActive={currentPath.startsWith(item.to)}
      collapsed={collapsed}
      onCollapsedChange={onCollapsedChange}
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
          <Tip label="Go back" side="bottom">
            <HeaderButton
              aria-label="Go back"
              disabled={!canGoBack}
              onClick={() => router.history.back()}
            >
              <ArrowLeft />
            </HeaderButton>
          </Tip>
          <Tip label={collapsed ? "Expand sidebar" : "Collapse sidebar"} side="bottom">
            <HeaderButton
              aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              aria-expanded={!collapsed}
              onClick={() => onCollapsedChange(!collapsed)}
            >
              {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
            </HeaderButton>
          </Tip>
        </div>
      </div>

      {/* Main nav */}
      <motion.nav
        layoutScroll
        aria-label="Pages"
        className="min-h-0 flex-1 space-y-2.5 overflow-x-hidden overflow-y-auto [scrollbar-width:none]! [&::-webkit-scrollbar]:hidden! px-3 pt-1 pb-3 [mask-image:linear-gradient(to_top,transparent,black_12px)]"
      >
        {groups.slice(0, 3).map((group) => (
          <div key={group.label} className="space-y-0.5">
            {group.items.map(renderItem)}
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
            className={cn(ROW, QUIET_ROW, collapsed ? "px-[13.5px]" : "px-[7.5px]")}
          >
            <Tile name="today" />
            <RowLabel collapsed={collapsed} left="left-[44.5px]">Today window</RowLabel>
          </button>
        </Hint>
        {groups[3].items.map(renderItem)}
        <SyncStatusIndicator collapsed={collapsed} />
      </div>
    </aside>
  );
}
