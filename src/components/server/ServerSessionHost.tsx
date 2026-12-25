import { useLayoutEffect, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { Terminal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { TabActiveProvider, useTabActive } from "@/components/layout/TabActive";
import { useAppTabStore } from "@/stores/appTabStore";
import { useServerSessionStore } from "@/stores/serverSessionStore";
import { ServerSessionTabs } from "./ServerSessionTabs";

// The sessions render into this element, which moves between pages. Moving a
// DOM node keeps the React tree, and so the connections, alive.
const sessionRoot = document.createElement("div");
sessionRoot.className = "h-full";

/** Owns every open server session. Mount once, outside the pages. */
export function ServerSessionHost() {
  const hasSessions = useServerSessionStore((s) => s.tabs.length > 0);
  const shownInTab = useServerSessionStore((s) => s.shownInTab);
  const isActive = useAppTabStore((s) => shownInTab !== null && s.activeTabId === shownInTab);
  const active = useMemo(() => ({ tabId: shownInTab, isActive }), [shownInTab, isActive]);
  if (!hasSessions) return null;
  return createPortal(
    <ErrorBoundary label="server sessions">
      <TabActiveProvider value={active}>
        <ServerSessionTabs />
      </TabActiveProvider>
    </ErrorBoundary>,
    sessionRoot,
  );
}

/** Where a page shows the sessions. The one in the visible app tab gets them. */
export function ServerSessionOutlet() {
  const ref = useRef<HTMLDivElement>(null);
  const { tabId, isActive } = useTabActive();

  // Layout effect: terminals measure themselves in a later effect and need to
  // be in the document by then.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !isActive) return;
    if (sessionRoot.parentNode !== el) el.appendChild(sessionRoot);
    const { setShownInTab } = useServerSessionStore.getState();
    setShownInTab(tabId);
    return () => setShownInTab(null);
  }, [tabId, isActive]);

  return <div ref={ref} className="h-full" />;
}

/** Returns from the server list to the sessions still running. */
export function OpenSessionsButton() {
  const count = useServerSessionStore((s) => s.tabs.length);
  const setVisible = useServerSessionStore((s) => s.setVisible);
  if (count === 0) return null;
  return (
    <Button
      size="sm"
      variant="outline"
      className="h-8 gap-1.5 text-xs"
      onClick={() => setVisible(true)}
    >
      <Terminal className="h-3.5 w-3.5" />
      {count} open session{count !== 1 ? "s" : ""}
    </Button>
  );
}
