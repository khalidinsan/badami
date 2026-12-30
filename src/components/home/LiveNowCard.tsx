import { useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useTabActive } from "@/components/layout/TabActive";
import { AppTile, type TileName } from "@/components/ui/app-tile";
import { Button } from "@/components/ui/button";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import { isMacOS } from "@/lib/platform";
import { openTarget } from "@/lib/openTarget";
import { stackHealthOf, useLocalDevStore } from "@/stores/localDevStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { LOCAL_DEV_ENABLED_SETTING_KEY, type StackPhase } from "@/types/localDev";
import { useOpenNow } from "./useOpenNow";

const PHASES: Record<StackPhase, { tone: StatusTone; status: string }> = {
  serving: { tone: "ok", status: "Running" },
  partial: { tone: "slow", status: "Partly running" },
  starting: { tone: "working", status: "Starting" },
  stopping: { tone: "working", status: "Stopping" },
  broken: { tone: "failed", status: "Needs attention" },
  stopped: { tone: "idle", status: "Stopped" },
};

/** Servers, databases, and local services that are on, each a click away. */
export function LiveNowCard() {
  const openNow = useOpenNow();
  const hasLocalDev = useSettingsStore(
    (s) => isMacOS() && (s.settings[LOCAL_DEV_ENABLED_SETTING_KEY] ?? "true") !== "false",
  );

  return (
    <section aria-labelledby="home-live" className="surface-card flex flex-col rounded-3xl p-5">
      <h2 id="home-live" className="mb-2 font-display text-[17px] font-semibold">
        Live now
      </h2>
      <div className="-mx-2 max-h-64 overflow-y-auto">
        <AnimatePresence initial={false}>
          {openNow.map((thing) => (
            <motion.div
              key={thing.id}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16, ease: "easeOut" }}
            >
              <LiveRow {...thing} onOpen={thing.open} />
            </motion.div>
          ))}
        </AnimatePresence>
        {hasLocalDev && <LocalDevRow />}
      </div>
      {openNow.length === 0 && (
        <div className="mt-auto space-y-3 pt-3">
          <p className="text-[13px] text-ink-2">
            No server or database is open. The ones you open stay here until you close them.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={() => openTarget("/servers")}>
              Open a server
            </Button>
            <Button size="sm" variant="secondary" onClick={() => openTarget("/database")}>
              Open a database
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}

function LiveRow({
  tile,
  title,
  detail,
  tone,
  status,
  onOpen,
}: {
  tile: TileName;
  title: string;
  detail: string;
  tone: StatusTone;
  status: string;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left transition-colors outline-none hover:bg-well focus-visible:bg-well"
    >
      <AppTile name={tile} className="size-9" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold">{title}</span>
        <span className="block truncate text-xs text-muted-foreground">{detail}</span>
      </span>
      <StatusPill tone={tone}>{status}</StatusPill>
    </button>
  );
}

function LocalDevRow() {
  const { isActive } = useTabActive();
  const services = useLocalDevStore((s) => s.services);
  const sitesResult = useLocalDevStore((s) => s.sitesResult);
  const settings = useLocalDevStore((s) => s.settings);
  const error = useLocalDevStore((s) => s.error);
  const [checked, setChecked] = useState(false);

  // The supervisor reports changes by itself. This is for what happened before.
  useEffect(() => {
    if (!isActive) return;
    const { refreshStatus, loadSettings, settings: loaded } = useLocalDevStore.getState();
    if (Object.keys(loaded).length === 0) void loadSettings();
    void refreshStatus().finally(() => setChecked(true));
  }, [isActive]);

  const { tone, status, detail } = useMemo(() => {
    if (services.length === 0) {
      if (!checked) return { tone: "working" as const, status: "Checking", detail: "Local web services" };
      if (error) return { tone: "failed" as const, status: "Couldn't check", detail: error };
    }
    const { phase, web } = stackHealthOf(useLocalDevStore.getState());
    if (web.requiredTotal === 0) {
      return { tone: "idle" as const, status: "Not set up", detail: "Run your sites on this Mac" };
    }
    const running = services.filter((s) => s.status.status === "running").map((s) => s.label);
    return {
      ...PHASES[phase],
      detail:
        phase === "partial"
          ? `Not running: ${web.missing.join(", ")}`
          : running.join(", ") || "No service is running",
    };
    // The health is made from these parts of the store
  }, [services, sitesResult, settings, error, checked]);

  return (
    <LiveRow
      tile="localdev"
      title="Local Dev"
      detail={detail}
      tone={tone}
      status={status}
      onOpen={() => openTarget("/local-dev")}
    />
  );
}
