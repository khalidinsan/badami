import { useLayoutEffect, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { History, Terminal, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { TabActiveProvider, useTabActive } from "@/components/layout/TabActive";
import { useAppTabStore } from "@/stores/appTabStore";
import { isInPlace, useServerSessionStore, type SessionPlace } from "@/stores/serverSessionStore";
import { Tip } from "@/components/ui/tooltip";
import { ServerFormHost } from "./ServerForm";
import { ServerSessionTabs } from "./ServerSessionTabs";
import { useLastSessions } from "./session/useLastSessions";

// The sessions render into this element, which moves between pages. Moving a
// DOM node keeps the React tree, and so the connections, alive.
const sessionRoot = document.createElement("div");
sessionRoot.className = "h-full";

/** Owns every open server session, and the server form. Mount once, outside the pages. */
export function ServerSessionHost() {
  const hasSessions = useServerSessionStore((s) => s.tabs.length > 0);
  const shownInTab = useServerSessionStore((s) => s.shownInTab);
  const isActive = useAppTabStore((s) => shownInTab !== null && s.activeTabId === shownInTab);
  const active = useMemo(() => ({ tabId: shownInTab, isActive }), [shownInTab, isActive]);
  return (
    <>
      {hasSessions &&
        createPortal(
          <ErrorBoundary label="server sessions">
            <TabActiveProvider value={active}>
              <ServerSessionTabs />
            </TabActiveProvider>
          </ErrorBoundary>,
          sessionRoot,
        )}
      <ServerFormHost />
    </>
  );
}

/** Where a page shows the sessions. The one in the visible app tab gets them. */
export function ServerSessionOutlet({ place }: { place: SessionPlace }) {
  const ref = useRef<HTMLDivElement>(null);
  const { tabId, isActive } = useTabActive();

  // Layout effect: terminals measure themselves in a later effect and need to
  // be in the document by then.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !isActive) return;
    if (sessionRoot.parentNode !== el) el.appendChild(sessionRoot);
    const { setShown } = useServerSessionStore.getState();
    setShown(tabId, place);
    return () => setShown(null, place);
  }, [tabId, isActive, place]);

  return <div ref={ref} className="h-full" />;
}

/** After a restart. Nothing connects before the user asks for it. */
function ReopenSessionsButton({ place }: { place: SessionPlace }) {
  const { names, reopen, dismiss } = useLastSessions(place);
  if (names.length === 0) return null;
  return (
    <div className="elev-card flex items-center rounded-full bg-card">
      <Tip label={names.join(", ")}>
        <Button variant="ghost" className="pr-2 text-blue-ink" onClick={reopen}>
          <History />
          {names.length === 1 ? "Reopen last session" : `Reopen last ${names.length} sessions`}
        </Button>
      </Tip>
      <Tip label="Don't offer the last sessions">
        <Button
          variant="ghost"
          size="icon-xs"
          className="mr-1.5"
          onClick={dismiss}
          aria-label="Don't offer the last sessions"
        >
          <X />
        </Button>
      </Tip>
    </div>
  );
}

/** Returns from the server list to the sessions still running, or to those of the last time. */
export function OpenSessionsButton({ place }: { place: SessionPlace }) {
  const sessions = useServerSessionStore((s) => s.tabs).filter((t) => isInPlace(t.server, place));
  const lastId = useServerSessionStore((s) => s.views[place]?.id);
  const count = sessions.length;
  if (count === 0) return <ReopenSessionsButton place={place} />;
  const next = sessions.find((t) => t.id === lastId) ?? sessions[count - 1];
  return (
    <Button variant="outline" className="text-blue-ink" onClick={() => useServerSessionStore.getState().setActiveTab(next.id, place)}>
      <Terminal />
      {count} open session{count !== 1 ? "s" : ""}
    </Button>
  );
}
