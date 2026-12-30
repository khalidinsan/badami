import { createRootRoute, Outlet, useLocation, useRouter } from "@tanstack/react-router";
import { useState, useEffect, useRef } from "react";
import { MainLayout } from "@/components/layout/MainLayout";
import { TabContentArea } from "@/components/layout/TabContentArea";
import { ServerSessionHost } from "@/components/server/ServerSessionHost";
import { useAppTabStore } from "@/stores/appTabStore";
import { CommandPalette } from "@/components/search/CommandPalette";
import { useWidgetWidth } from "@/components/ai/AiWidget";
import { Toaster } from "@/components/ui/sonner";
import { OnboardingDialog } from "@/components/OnboardingDialog";
import { ConfirmHost } from "@/components/ConfirmHost";
import { VaultDialogs } from "@/components/credentials/VaultDialogs";
import { UnlockDialog } from "@/components/credentials/UnlockDialog";
import { BrowserRequests } from "@/components/settings/BrowserRequests";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { TabActiveProvider } from "@/components/layout/TabActive";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { register, unregister } from "@tauri-apps/plugin-global-shortcut";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { useAppUpdater } from "@/hooks/useAppUpdater";
import { useExpiryCheck } from "@/hooks/useExpiryCheck";
import { useReminderChecker } from "@/hooks/useReminderChecker";
import { useVaultAutoLock } from "@/hooks/useVaultAutoLock";
import { useAiWidgetStore } from "@/stores/aiWidgetStore";
import { acquireServiceEvents, openDoctorEmitter } from "@/stores/localDevStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { toastError } from "@/lib/errors";
import { openTarget } from "@/lib/openTarget";
import { isMacOS } from "@/lib/platform";
import { useFlushOnQuit, useQuitGuard } from "@/lib/quit";
import { LOCAL_DEV_ENABLED_SETTING_KEY } from "@/types/localDev";

// Tab types rendered by the router's Outlet (e.g. project detail with nested routes)
const ROUTER_TAB_TYPES = new Set(["project"]);

export const Route = createRootRoute({
  component: RootComponent,
});

const isMainWindow = getCurrentWindow().label === "main";

function RootComponent() {
  return isMainWindow ? <MainWindow /> : <SecondaryWindow />;
}

/** Today and Quick Search: one page, without tabs or background checks. */
function SecondaryWindow() {
  useFlushOnQuit();
  return (
    <>
      <Outlet />
      <ConfirmHost />
      <UnlockDialog />
    </>
  );
}

function MainWindow() {
  const location = useLocation();
  const router = useRouter();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const activeTab = useAppTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId));

  useQuitGuard();
  useExpiryCheck();
  useReminderChecker();
  useVaultAutoLock();

  // The tabs decide what is shown, and the router follows.
  useEffect(() => {
    const { pathname } = router.history.location;
    if (activeTab && activeTab.route !== pathname) {
      router.navigate({ to: activeTab.route as any, replace: pathname === "/" });
    }
  }, [router, activeTab?.id, activeTab?.route]);

  // The router moved on its own: a link inside a project, or Back.
  const followedPath = useRef(location.pathname);
  useEffect(() => {
    if (followedPath.current === location.pathname) return;
    followedPath.current = location.pathname;
    // Skip a path that has already been left again.
    if (location.pathname === "/" || location.pathname !== router.history.location.pathname) return;
    const { tabs, activeTabId, openPath } = useAppTabStore.getState();
    const current = tabs.find((t) => t.id === activeTabId);
    if (current?.route === location.pathname) return;
    if (current?.type === "project" && location.pathname === `/projects/${current.contextId}`) {
      useAppTabStore.setState({
        tabs: tabs.map((t) => (t.id === activeTabId ? { ...t, route: location.pathname } : t)),
      });
    } else {
      openPath(location.pathname);
    }
  }, [router, location.pathname]);

  // Quick Search and Today open things here.
  useEffect(() => {
    const unlisten = listen<string>("navigate", (event) => openTarget(event.payload));
    return () => {
      unlisten.then((stop) => stop()).catch(() => {});
    };
  }, []);

  // Rust closes the window and sets the Dock icon, so it needs these settings.
  const closeToTray = useSettingsStore((s) => s.settings.close_to_tray !== "false");
  const showDockIcon = useSettingsStore((s) => s.settings.show_dock_icon !== "false");
  useEffect(() => {
    invoke("set_window_settings", { closeToTray, showDockIcon }).catch((err) =>
      toastError("Couldn't apply the window settings", err),
    );
  }, [closeToTray, showDockIcon]);

  // Look for an update once, after startup has settled down.
  useEffect(() => {
    if (import.meta.env.DEV) return;
    const timer = setTimeout(
      () => void useAppUpdater.getState().checkForUpdates({ silent: true }),
      15_000,
    );
    return () => clearTimeout(timer);
  }, []);

  // Local Dev — subscribe to supervisor events globally when the feature is
  // enabled on macOS. The subscription is refcounted inside the store, so
  // additional per-route acquires are safe. Globally mounted so a MariaDB
  // crash toast / OS notification fires even when the user is on another
  // app tab. Non-macOS skips entirely (supervisor is a no-op there).
  const localDevEventsEnabled = useSettingsStore(
    (s) =>
      isMacOS() &&
      (s.settings[LOCAL_DEV_ENABLED_SETTING_KEY] ?? "true") !== "false",
  );
  useEffect(() => {
    if (!localDevEventsEnabled) return;
    const release = acquireServiceEvents();
    return () => {
      try {
        release();
      } catch (err) {
        console.error("release service events failed", err);
      }
    };
  }, [localDevEventsEnabled]);

  // Local Dev — route-level handler for `openDoctorEmitter`. If the Local Dev
  // tab is already mounted (tab keep-alive), its own subscriber flips to the
  // Doctor sub-tab. If no Local Dev tab exists yet (user triggered DNS
  // unhealthy from a project panel without ever visiting Local Dev), we open
  // one here first and the route's mount effect picks up the pending request
  // via `consumePendingOpenDoctor()`.
  useEffect(() => {
    if (!isMacOS()) return;
    const unsub = openDoctorEmitter.subscribe(() =>
      useAppTabStore.getState().openPath("/local-dev"),
    );
    return () => {
      unsub();
    };
  }, []);

  // Set overlay titlebar on macOS main window so traffic lights sit inside content
  useEffect(() => {
    if (!isMacOS()) return;
    getCurrentWindow().setTitleBarStyle("overlay").catch(() => {});
  }, []);

  // Cmd+K to open the palette, Ctrl+K outside macOS (there it edits text)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((isMacOS() ? e.metaKey : e.ctrlKey) && !e.shiftKey && !e.altKey && e.key === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  // Register global shortcut (works even when app not focused)
  useEffect(() => {
    const shortcut = isMacOS() ? "Command+Shift+K" : "Control+Shift+K";

    let cancelled = false;

    // Delay registration slightly to avoid race with HMR cleanup
    const timer = setTimeout(() => {
      if (cancelled) return;
      // Only this one: Quick Access has its own, registered by Rust
      unregister(shortcut).catch(() => {}).finally(() => {
        if (cancelled) return;
        register(shortcut, async ({ state }) => {
          if (state !== "Pressed") return;
          // Try to show existing search window
          const existing = await WebviewWindow.getByLabel("search");
          if (existing) {
            await existing.show();
            await existing.setFocus();
            return;
          }
          // Create new search window
          const searchWin = new WebviewWindow("search", {
            url: "/search",
            title: "Quick Search",
            width: 560,
            height: 500,
            decorations: false,
            transparent: false,
            alwaysOnTop: true,
            resizable: false,
            center: true,
            focus: true,
          });
          searchWin.once("tauri://created", async () => {
            await searchWin.setFocus();
          });
        }).catch(() => {});
      });
    }, 100);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      unregister(shortcut).catch(() => {});
    };
  }, []);

  // Is the active tab router-rendered (project detail)?
  const isRouterTab = activeTab && ROUTER_TAB_TYPES.has(activeTab.type);

  return (
    <MainLayout onSearch={() => setPaletteOpen(true)}>
      <ErrorBoundary label="app shell">
        {/* Keep-alive tabs — each panel has its own boundary inside TabContentArea */}
        <div className={isRouterTab ? "hidden" : "h-full"}>
          <TabContentArea />
        </div>
        {/* Router Outlet — project detail renders here, other routes return null */}
        <div className={isRouterTab ? "h-full" : "hidden"}>
          <ErrorBoundary key={activeTab?.id} label="project view">
            <TabActiveProvider value={{ tabId: activeTab?.id ?? null, isActive: !!isRouterTab }}>
              <Outlet />
            </TabActiveProvider>
          </ErrorBoundary>
        </div>
      </ErrorBoundary>
      <ServerSessionHost />
      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        onNavigate={openTarget}
      />
      <OnboardingDialog />
      <BrowserRequests />
      <ConfirmHost />
      <UnlockDialog />
      <VaultDialogs />
      <AppToaster />
    </MainLayout>
  );
}

const TOAST_WIDTH = 356;

/** Above the round AI button, or beside the open AI widget, whose message field is in the same corner. */
function AppToaster() {
  const widget = useWidgetWidth();
  const isOpen = useAiWidgetStore((s) => s.open) && widget > 0;
  const offset = isOpen
    ? { bottom: 24, right: `clamp(24px, ${widget + 24}px, 100vw - ${TOAST_WIDTH + 24}px)` }
    : { bottom: 88, right: 24 };
  return <Toaster richColors position="bottom-right" offset={offset} />;
}
