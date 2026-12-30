import { Fragment, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ChevronDown, Ellipsis } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { InfraRows } from "@/components/local-dev/InfraRows";
import { ServiceRow } from "@/components/local-dev/ServiceRow";
import { cn } from "@/lib/utils";
import { GROUP_LABELS, isStackBusy, useLocalDevStore } from "@/stores/localDevStore";
import { isServiceRunning, phpVersionOf, type ServiceStatusReport } from "@/types/localDev";
import { useStackHealth } from "./serviceView";

/** nginx first: every request enters through it. */
function rowRank(s: ServiceStatusReport): number {
  if (s.id === "nginx") return 0;
  if (phpVersionOf(s)) return 1;
  if (s.id === "redis") return 3;
  return 2;
}

/** Every service on one row, with DNS and the web address below them. */
export function ServicesCard() {
  const services = useLocalDevStore((s) => s.services);
  const startErrors = useLocalDevStore((s) => s.startErrors);
  const serviceBusy = useLocalDevStore((s) => s.serviceBusy);
  const setTab = useLocalDevStore((s) => s.setTab);
  const { health } = useStackHealth();
  const [showAll, setShowAll] = useState(false);

  const rows = services
    .filter((s) => s.id !== "dnsmasq")
    .sort(
      (a, b) => rowRank(a) - rowRank(b) || b.id.localeCompare(a.id, undefined, { numeric: true }),
    );
  /** Shown unprompted: needed, on, or broken. The rest are spare PHP versions and the like. */
  const isMain = (s: ServiceStatusReport) =>
    health.requiredIds.has(s.id) ||
    s.status.status === "unhealthy" ||
    s.status.status === "error" ||
    isServiceRunning(s.status) ||
    !!serviceBusy[s.id] ||
    !!startErrors[s.id];
  const spare = rows.filter((s) => !isMain(s));
  const row = (service: ServiceStatusReport) => (
    <ServiceRow key={service.id} service={service} required={health.requiredIds.has(service.id)} />
  );

  return (
    <section className="surface-card @container px-[18px] pt-4 pb-3" aria-label="Services">
      <div className="mb-1 flex items-center gap-2">
        <h2 className="flex-1 font-display text-[17px] font-semibold">Services</h2>
        <button
          type="button"
          onClick={() => setTab("settings")}
          className="rounded-md text-[13px] font-semibold text-blue-ink hover:underline"
        >
          Versions
        </button>
        <GroupMenu />
      </div>

      {rows.filter(isMain).map(row)}
      <AnimatePresence initial={false}>
        {showAll &&
          spare.map((service) => (
            <motion.div
              key={service.id}
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ type: "spring", stiffness: 420, damping: 34 }}
            >
              {row(service)}
            </motion.div>
          ))}
      </AnimatePresence>
      {spare.length > 0 && (
        <Button variant="ghost" size="sm" aria-expanded={showAll} onClick={() => setShowAll((v) => !v)}>
          <ChevronDown className={cn("transition-transform", showAll && "rotate-180")} />
          {showAll ? "Hide services that aren't needed" : `Show ${spare.length} more`}
        </Button>
      )}

      <div className="mt-2 border-t border-border pt-1">
        <InfraRows />
      </div>
    </section>
  );
}

/** Web and data services can also run without each other. */
function GroupMenu() {
  const { health } = useStackHealth();
  const busy = useLocalDevStore(isStackBusy);
  const startGroup = useLocalDevStore((s) => s.startGroup);
  const stopGroup = useLocalDevStore((s) => s.stopGroup);
  const restartGroup = useLocalDevStore((s) => s.restartGroup);
  const groups = [health.web, health.data].filter((g) => g.members.length > 0);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="icon-sm" variant="ghost" aria-label="Start or stop a group of services">
          <Ellipsis />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {busy && <DropdownMenuLabel>Wait for the current action</DropdownMenuLabel>}
        {groups.map((g, i) => {
          const anyRunning = g.members.some((s) => isServiceRunning(s.status));
          return (
            <Fragment key={g.group}>
              {i > 0 && <DropdownMenuSeparator />}
              <DropdownMenuLabel>
                {GROUP_LABELS[g.group]}: {g.group === "web" ? "nginx and PHP" : "MariaDB and Redis"}
              </DropdownMenuLabel>
              <DropdownMenuItem
                disabled={busy || g.healthy || g.requiredTotal === 0}
                onSelect={() => void startGroup(g.group)}
              >
                Start
              </DropdownMenuItem>
              <DropdownMenuItem disabled={busy || !anyRunning} onSelect={() => void restartGroup(g.group)}>
                Restart
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={busy || !(anyRunning || g.faulted)}
                onSelect={() => void stopGroup(g.group)}
              >
                Stop
              </DropdownMenuItem>
            </Fragment>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
