import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { RefreshIcon } from "@/components/ui/motion";
import { PageHeader } from "@/components/ui/page-header";
import { Segmented } from "@/components/ui/segmented";
import { Tip } from "@/components/ui/tooltip";
import { EmptyState } from "@/components/ui/view-state";
import { ServicesPanel } from "@/components/local-dev/ServicesPanel";
import { DnsDegradedBanner } from "@/components/local-dev/DnsDegradedBanner";
import { SitesPanel } from "@/components/local-dev/SitesPanel";
import { DoctorPanel } from "@/components/local-dev/DoctorPanel";
import { BinarySettings } from "@/components/local-dev/BinarySettings";
import { useStackHealth } from "@/components/local-dev/serviceView";
import {
  acquireServiceEvents,
  acquireStatusPolling,
  consumePendingOpenDoctor,
  openDoctorEmitter,
  setLocalDevTabActive,
  useLocalDevStore,
  type LocalDevTab,
} from "@/stores/localDevStore";
import { useAppTabStore } from "@/stores/appTabStore";
import { useShowing } from "@/lib/currentView";
import { isMacOS } from "@/lib/platform";

export const Route = createFileRoute("/local-dev/")({
  component: () => null,
});

const TABS: { value: LocalDevTab; label: string }[] = [
  { value: "services", label: "Services" },
  { value: "sites", label: "Sites" },
  { value: "doctor", label: "Doctor" },
  { value: "settings", label: "Settings" },
];

/** The state of the stack in a few words, on every tab. */
function useSubtitle(): string {
  const run = useLocalDevStore((s) => s.run);
  const known = useLocalDevStore((s) => s.services.length > 0);
  const { running, needed, off, alive } = useStackHealth();
  if (run?.action === "stop") return "Stopping";
  if (run) {
    const at = Math.min(run.settled.length + 1, run.ids.length);
    return run.ids.length > 0 ? `Starting ${at} of ${run.ids.length}` : "Starting";
  }
  if (!known) return "Sites, PHP, and databases on this Mac";
  if (!alive) return "Everything stopped";
  if (off.length > 0) return `${needed - off.length} of ${needed} running`;
  return `${running} service${running === 1 ? "" : "s"} running`;
}

export function LocalDevPage() {
  const mac = isMacOS();
  const discover = useLocalDevStore((s) => s.discover);
  const loadSettings = useLocalDevStore((s) => s.loadSettings);
  const listSites = useLocalDevStore((s) => s.listSites);
  const loadBootstrapStatus = useLocalDevStore((s) => s.loadBootstrapStatus);
  const refreshStatus = useLocalDevStore((s) => s.refreshStatus);
  const probeDns = useLocalDevStore((s) => s.probeDns);
  const tab = useLocalDevStore((s) => s.tab);
  const setTab = useLocalDevStore((s) => s.setTab);
  const subtitle = useSubtitle();
  const [refreshing, setRefreshing] = useState(false);
  useShowing({ kind: "local_dev_tab", title: tab });
  /** Only poll while a local-dev tab is the active (visible) tab — not keep-alive hidden. */
  const localDevActive = useAppTabStore((s) => {
    const t = s.tabs.find((x) => x.id === s.activeTabId);
    return t?.type === "local-dev";
  });

  useEffect(() => {
    if (!mac || !localDevActive) return;
    // Tell the shared poller we are the active app tab so it stops skipping.
    // Returned flag is per-mount: unmount sets back to false and the poller
    // pauses until the next activation.
    setLocalDevTabActive(true);
    void discover();
    // Sites feed the required-PHP-version set behind the honest service counts,
    // so the Services tab needs them too — not just the Sites tab.
    void listSites();
    // The DNS and address rows report from these two: bootstrap status carries
    // the real listen/bind ports, and the probe is the only proof that
    // resolution works. Both ask about the configured TLD, so the settings come
    // first.
    void loadSettings().then(() => {
      void loadBootstrapStatus();
      void probeDns();
    });
    const releasePolling = acquireStatusPolling();
    // Service event bus is already acquired at the app root (so crashes toast
    // when the user is on another app tab too). Acquire again here only to
    // keep the subscription alive when the root count drops to zero during
    // sync-settings or feature-flag changes — refcounted, so safe.
    const releaseEvents = acquireServiceEvents();
    return () => {
      setLocalDevTabActive(false);
      releasePolling();
      releaseEvents();
    };
  }, [
    mac,
    localDevActive,
    discover,
    loadSettings,
    listSites,
    loadBootstrapStatus,
    probeDns,
  ]);

  const openBootstrap = useCallback(() => setTab("settings"), [setTab]);

  // Toast actions emit via `openDoctorEmitter` so the store never imports a
  // router — subscribe here and switch tab in response. One listener per
  // route mount; cleaned up on unmount. Also honour any pending request that
  // fired before the route was mounted (user clicked "Open Doctor" from a
  // project panel without ever having opened Local Dev before).
  useEffect(() => {
    if (consumePendingOpenDoctor()) {
      setTab("doctor");
    }
    const unsub = openDoctorEmitter.subscribe(() => {
      setTab("doctor");
    });
    return () => {
      unsub();
    };
  }, [setTab]);

  if (!mac) {
    return (
      <EmptyState
        art="localdev"
        className="h-full"
        title="Local Dev needs a Mac"
        description="It runs nginx, PHP, and databases in a way that only works on macOS."
      />
    );
  }

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Local Dev"
        subtitle={subtitle}
        actions={
          <>
            <Segmented label="Local Dev section" value={tab} onChange={setTab} options={TABS} />
            {tab === "services" && (
              <Tip label="Refresh status">
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Refresh status"
                  disabled={refreshing}
                  onClick={async () => {
                    setRefreshing(true);
                    await Promise.all([refreshStatus(), probeDns()]);
                    setRefreshing(false);
                  }}
                >
                  <RefreshIcon busy={refreshing} />
                </Button>
              </Tip>
            )}
          </>
        }
      />

      {/* The Services tab has its own DNS row, so the banner would be redundant there. */}
      {tab !== "services" && <DnsDegradedBanner />}

      <div key={tab} className="motion-page min-h-0 flex-1">
        {tab === "services" && <ServicesPanel active={localDevActive} />}
        {tab === "sites" && <SitesPanel />}
        {tab === "doctor" && <DoctorPanel onOpenBootstrap={openBootstrap} />}
        {tab === "settings" && <BinarySettings />}
      </div>
    </div>
  );
}
