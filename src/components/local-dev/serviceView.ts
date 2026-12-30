import { useMemo } from "react";
import type { StatusTone } from "@/components/ui/status-pill";
import { plainReason } from "@/lib/localDevUtils";
import { serviceName, servicePort, useLocalDevStore } from "@/stores/localDevStore";
import {
  computeDnsSetup,
  computeStackHealth,
  DEFAULT_LOCAL_DEV_SETTINGS,
  isServiceBusy,
  isServiceRunning,
  serviceStatusDetail,
  type ServiceStatusReport,
} from "@/types/localDev";

/** What a service is doing, as shown to the user. */
export interface ServiceView {
  tone: StatusTone;
  label: string;
  /** Position of its switch */
  on: boolean;
  /** Something runs on it now, so its controls wait */
  busy: boolean;
  /** Why it doesn't work, in plain words */
  problem: string | null;
}

export function useServiceView(service: ServiceStatusReport): ServiceView {
  const action = useLocalDevStore((s) => s.serviceBusy[service.id]);
  const startError = useLocalDevStore((s) => s.startErrors[service.id]);
  const run = useLocalDevStore((s) => s.run);
  const stackBusy = useLocalDevStore((s) => s.stackBusy);
  const port = useLocalDevStore((s) => servicePort(s, service.id));

  const { status } = service;
  const running = isServiceRunning(status);
  const working = (label: string, on: boolean): ServiceView => ({
    tone: "working",
    label,
    on,
    busy: true,
    problem: null,
  });
  if (action === "start") return working("Starting", true);
  if (action === "restart") return working("Restarting", true);
  if (action === "stop") return working("Stopping", false);
  if (run?.ids.includes(service.id) && !run.settled.includes(service.id)) {
    if (run.action === "stop") return working("Stopping", false);
    if (!running && !run.cancelled) {
      return { tone: "idle", label: "Waiting", on: true, busy: true, problem: null };
    }
  }
  const busy = stackBusy || isServiceBusy(status);
  if (startError && !running) {
    return {
      tone: "failed",
      label: "Couldn't start",
      on: false,
      busy,
      problem: plainReason(startError, port),
    };
  }
  const detail = serviceStatusDetail(status);
  const problem = detail && plainReason(detail, port);
  switch (status.status) {
    case "running":
      return { tone: "ok", label: "Running", on: true, busy, problem };
    case "starting":
      return working("Starting", true);
    case "stopping":
      return working("Stopping", false);
    case "unhealthy":
      // Without a process of ours there is nothing to stop.
      return { tone: "failed", label: "Problem", on: !!status.pid, busy, problem };
    case "error":
      return { tone: "failed", label: "Couldn't start", on: false, busy, problem };
    case "unavailable":
      return { tone: "idle", label: "Not installed", on: false, busy, problem: null };
    default:
      return { tone: "idle", label: "Stopped", on: false, busy, problem };
  }
}

/** The state of the whole stack, derived so it can't go stale. */
export function useStackHealth() {
  const services = useLocalDevStore((s) => s.services);
  const sitesResult = useLocalDevStore((s) => s.sitesResult);
  const settings = useLocalDevStore((s) => s.settings);
  const dnsProbe = useLocalDevStore((s) => s.dnsProbe);
  const bootstrap = useLocalDevStore((s) => s.bootstrapStatus);
  return useMemo(() => {
    const health = computeStackHealth({
      services,
      sites: sitesResult?.sites ?? [],
      defaultPhpVersion:
        settings.default_php_version || DEFAULT_LOCAL_DEV_SETTINGS.default_php_version,
      dnsProbe,
      bootstrap,
    });
    const dns = computeDnsSetup({ services, bootstrap, probe: dnsProbe });
    // Another program may already answer for DNS, so ours isn't needed.
    const needed = services.filter(
      (s) => health.requiredIds.has(s.id) && !(s.id === "dnsmasq" && dns.kind === "adopted"),
    );
    const off = needed.filter((s) => !isServiceRunning(s.status)).map(serviceName);
    return {
      health,
      dns,
      off,
      needed: needed.length,
      running: services.filter((s) => isServiceRunning(s.status)).length,
      /** Something can still be stopped, including a service that hangs */
      alive: services.some((s) => {
        const { status } = s;
        return isServiceRunning(status) || isServiceBusy(status) || (status.status === "unhealthy" && !!status.pid);
      }),
    };
  }, [services, sitesResult, settings, dnsProbe, bootstrap]);
}

/** `/Users/me/Sites/shop` as `~/Sites/shop` */
export function shortPath(path: string): string {
  return path.replace(/^\/Users\/[^/]+/, "~");
}
