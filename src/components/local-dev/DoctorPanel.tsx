import { useEffect } from "react";
import { CircleAlert, CircleCheck, Info, TriangleAlert, Wrench } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NoticeSlot } from "@/components/ui/notice";
import { RefreshIcon } from "@/components/ui/motion";
import { StatusPill } from "@/components/ui/status-pill";
import { LoadErrorNote, LoadingLine } from "@/components/local-dev/LoadErrorNote";
import { RecentEventsCard } from "@/components/local-dev/RecentEventsCard";
import { Fact, Section } from "@/components/local-dev/Section";
import { siteActionKey, useLocalDevStore } from "@/stores/localDevStore";
import {
  formatBytes,
  type DoctorDnsMode,
  type DoctorFinding,
  type FindingSeverity,
  type MariadbPreflight,
} from "@/types/localDev";
import { cn } from "@/lib/utils";
import { shortPath } from "./serviceView";

function mariadbPreflightDetail(result: MariadbPreflight): string {
  switch (result.kind) {
    case "ok_to_start":
      return "Ready to start";
    case "adopt":
      return `Running. ${result.reason}`;
    case "hard_fail":
      return result.reason;
  }
}

const SEVERITY: Record<FindingSeverity, { icon: typeof Info; label: string; className: string }> = {
  error: { icon: CircleAlert, label: "Error", className: "text-danger-ink" },
  warn: { icon: TriangleAlert, label: "Warning", className: "text-warning-ink" },
  info: { icon: Info, label: "Note", className: "text-ink-2" },
};

const DNS_MODES: Record<DoctorDnsMode, string> = {
  d0_adopt: "through another program",
  d1_b_lite: "on port 53",
  d2_high_port: "on its own port",
  d3_degraded: "DNS isn't set up",
};

interface FindingFix {
  label: string;
  /** Key into the store's `fixBusy` map, when the action tracks progress. */
  busyKey?: string;
  run: () => void;
}

/** The buttons that fix a finding. An id that isn't listed here has none. */
function fixesFor(finding: DoctorFinding, actions: FixActions): FindingFix[] {
  switch (true) {
    case finding.id === "dns.port_mismatch":
      return [{ label: "Repair DNS", busyKey: "dns", run: actions.fixDnsPort }];
    case finding.id === "dns.not_set_up":
      return [{ label: "Set up DNS", run: actions.openSettings }];
    case finding.id === "dns.not_answering":
      return [
        ...(actions.dnsStartable
          ? [{ label: "Start DNS", busyKey: "dnsmasq", run: actions.startDnsmasq }]
          : []),
        { label: "Set up DNS", run: actions.openSettings },
      ];
    case finding.id.startsWith("binary."):
    case finding.id === "tls.ca_not_trusted":
      return [{ label: "Open Settings", run: actions.openSettings }];
    case finding.id.startsWith("tls.cert_missing."): {
      const site = finding.id.slice("tls.cert_missing.".length);
      return [{ label: "Make a new one", busyKey: siteActionKey(site), run: () => actions.renewCertificate(site) }];
    }
    case finding.id.startsWith("fpm.chdir.bad."):
      return [{ label: "Rebuild configs", busyKey: "configs", run: actions.generateConfigs }];
    case finding.id.startsWith("fpm.socket.stale."): {
      const tag = finding.id.slice("fpm.socket.stale.".length);
      if (!/^\d{2,}$/.test(tag)) return [];
      const service = `php-fpm-${tag[0]}.${tag.slice(1)}`;
      return [{ label: "Start again", busyKey: service, run: () => actions.restart(service) }];
    }
    case finding.id === "nginx.test_failed":
      return [
        { label: "Rebuild configs", busyKey: "configs", run: actions.generateConfigs },
        { label: "Show nginx log", run: actions.showNginxLog },
      ];
    case finding.id === "runtime.valet_server.missing":
      return [
        {
          label: "Install runtime files",
          busyKey: "resources",
          run: actions.installResources,
        },
      ];
    case finding.id === "mariadb.hard_fail":
      // Almost always a live mysqld holding the same datadir.
      return [
        {
          label: "Check again",
          busyKey: "recheck",
          run: actions.recheckServices,
        },
      ];
    case finding.id === "logs.total_large" || finding.id.startsWith("logs.file_large."):
      return [{ label: "Open logs folder", run: actions.revealLogs }];
    default:
      return [];
  }
}

interface FixActions {
  dnsStartable: boolean;
  startDnsmasq: () => void;
  fixDnsPort: () => void;
  openSettings: () => void;
  renewCertificate: (site: string) => void;
  restart: (service: string) => void;
  generateConfigs: () => void;
  installResources: () => void;
  showNginxLog: () => void;
  recheckServices: () => void;
  revealLogs: () => void;
}

function FindingRow({
  finding,
  actions,
  fixBusy,
}: {
  finding: DoctorFinding;
  actions: FixActions;
  fixBusy: Record<string, unknown>;
}) {
  const { icon: Icon, label, className } = SEVERITY[finding.severity];
  const fixes = fixesFor(finding, actions);
  return (
    <li className="flex items-start gap-2.5 border-t border-border py-3 first:border-0 first:pt-0 last:pb-0">
      <Icon className={cn("mt-0.5 size-4 shrink-0", className)} aria-label={label} />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium break-words">{finding.message}</p>
        {finding.hint && <p className="mt-0.5 text-[13px] break-words text-ink-2">{finding.hint}</p>}
      </div>
      {fixes.length > 0 && (
        <div className="flex shrink-0 flex-wrap justify-end gap-1.5">
          {fixes.map((fix, i) => (
            <Button
              key={fix.label}
              size="sm"
              variant={i === 0 ? "secondary" : "ghost"}
              loading={!!fix.busyKey && !!fixBusy[fix.busyKey]}
              onClick={fix.run}
            >
              {i === 0 && <Wrench />}
              {fix.label}
            </Button>
          ))}
        </div>
      )}
    </li>
  );
}

function relativeTime(ts: number): string {
  const secs = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (secs < 45) return "just now";
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins} min ago`;
  return `${Math.round(mins / 60)} h ago`;
}

interface DoctorPanelProps {
  onOpenSettings?: () => void;
}

export function DoctorPanel({ onOpenSettings }: DoctorPanelProps = {}) {
  const doctorReport = useLocalDevStore((s) => s.doctorReport);
  const refreshSpecs = useLocalDevStore((s) => s.refreshSpecs);
  const doctorRanAt = useLocalDevStore((s) => s.doctorRanAt);
  const doctorBusy = useLocalDevStore((s) => s.doctorBusy);
  const fixBusy = useLocalDevStore((s) => s.fixBusy);
  const services = useLocalDevStore((s) => s.services);
  const serviceBusy = useLocalDevStore((s) => s.serviceBusy);
  const siteBusy = useLocalDevStore((s) => s.siteBusy);
  const secureSite = useLocalDevStore((s) => s.secureSite);
  const runDoctor = useLocalDevStore((s) => s.runDoctor);
  const loadSettings = useLocalDevStore((s) => s.loadSettings);
  const startService = useLocalDevStore((s) => s.startService);
  const restartService = useLocalDevStore((s) => s.restartService);
  const fixDnsPortMismatch = useLocalDevStore((s) => s.fixDnsPortMismatch);
  const generateConfigs = useLocalDevStore((s) => s.generateConfigs);
  const installRuntimeResources = useLocalDevStore((s) => s.installRuntimeResources);
  const revealLogsDir = useLocalDevStore((s) => s.revealLogsDir);
  const probeDns = useLocalDevStore((s) => s.probeDns);
  const openServiceLog = useLocalDevStore((s) => s.openServiceLog);
  const loadError = useLocalDevStore((s) => s.loadErrors.doctor);

  // No `force` on mount: doctor probes ports and shells out to `nginx -t`, so
  // re-running it on every tab visit stalled the panel. The store reuses a
  // report younger than its TTL; the button below always forces.
  useEffect(() => {
    void loadSettings();
    void runDoctor();
  }, [loadSettings, runDoctor]);

  const report = doctorReport;
  const findings = report?.findings ?? [];
  const errors = findings.filter((f) => f.severity === "error").length;
  const warns = findings.filter((f) => f.severity === "warn").length;

  const dnsService = services.find((s) => s.id === "dnsmasq");
  // An unhealthy service refuses a plain start (see ServiceRow's rule), so the
  // recovery path is restart. Offering "Start" there was a button that could not
  // succeed.
  const dnsNeedsRestart =
    dnsService?.status.status === "unhealthy" ||
    dnsService?.status.status === "starting" ||
    dnsService?.status.status === "stopping";
  const fixActions: FixActions = {
    dnsStartable:
      !!dnsService && dnsService.binary_present && dnsService.status.status !== "running",
    startDnsmasq: async () => {
      await (dnsNeedsRestart ? restartService("dnsmasq") : startService("dnsmasq"));
      await probeDns();
      await runDoctor({ force: true });
    },
    fixDnsPort: () => void fixDnsPortMismatch(),
    openSettings: () => onOpenSettings?.(),
    renewCertificate: async (site) => {
      await secureSite(site);
      await runDoctor({ force: true });
    },
    restart: async (service) => {
      await restartService(service);
      await runDoctor({ force: true });
    },
    generateConfigs: () => void generateConfigs(),
    installResources: () => void installRuntimeResources(),
    showNginxLog: () => openServiceLog("nginx"),
    recheckServices: async () => {
      await refreshSpecs();
      await runDoctor({ force: true });
    },
    revealLogs: () => void revealLogsDir(),
  };
  const mergedFixBusy = {
    ...fixBusy,
    ...siteBusy,
    ...serviceBusy,
    recheck: doctorBusy,
  };

  const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

  return (
    <div className="h-full overflow-y-auto px-6 pt-1 pb-24">
      <div className="mx-auto flex max-w-3xl flex-col gap-4">
        <Section
          title={
            !report
              ? "Checking your setup"
              : errors > 0
                ? `${count(errors, "problem")} to fix`
                : warns > 0
                  ? "Works, with things to look at"
                  : "Everything looks good"
          }
          description={
            <>
              The checks only read. They never start a service or change your data.
              {doctorRanAt ? ` Last run ${relativeTime(doctorRanAt)}.` : ""}
            </>
          }
          actions={
            <>
              {report && (
                <StatusPill tone={errors > 0 ? "failed" : warns > 0 ? "slow" : "ok"}>
                  {errors > 0
                    ? count(errors, "error")
                    : warns > 0
                      ? count(warns, "warning")
                      : "All checks passed"}
                </StatusPill>
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={doctorBusy}
                onClick={() => void runDoctor({ force: true })}
              >
                <RefreshIcon busy={doctorBusy} />
                {doctorBusy ? "Checking" : "Check again"}
              </Button>
            </>
          }
        >
          {!report ? (
            loadError ? (
              <LoadErrorNote
                title="Couldn't run the checks"
                error={loadError}
                onRetry={() => void runDoctor({ force: true })}
              />
            ) : (
              <LoadingLine>Checking ports, configs, and DNS</LoadingLine>
            )
          ) : (
            <>
              <NoticeSlot>
                {loadError && (
                  <LoadErrorNote
                    stale
                    title="The last run failed. These results are older."
                    error={loadError}
                    onRetry={() => void runDoctor({ force: true })}
                  />
                )}
              </NoticeSlot>
              <div className="grid gap-2 sm:grid-cols-2">
                <Fact
                  ok={report.dns_healthy}
                  title="Site addresses"
                  detail={
                    report.dns.resolved.length > 0
                      ? `${report.dns.hostname} goes to ${report.dns.resolved.join(", ")}, ${DNS_MODES[report.dns.mode]}`
                      : `${report.dns.hostname} doesn't resolve, ${DNS_MODES[report.dns.mode]}`
                  }
                />
                <Fact
                  ok={report.ready_for_mariadb_start}
                  title="MariaDB"
                  detail={mariadbPreflightDetail(report.mariadb.result)}
                />
                <Fact
                  ok={report.nginx_test.ok || !report.nginx_test.ran}
                  title="nginx config"
                  detail={
                    report.nginx_test.ran
                      ? report.nginx_test.ok
                        ? "No mistakes found"
                        : report.nginx_test.stderr || "The config test failed"
                      : report.nginx_test.skip_reason || "Not tested"
                  }
                />
                <Fact
                  ok={!report.logs.total_warn}
                  title="Log files"
                  detail={`${formatBytes(report.logs.total_bytes)} in ${shortPath(report.logs.logs_dir)}`}
                />
              </div>
            </>
          )}
        </Section>

        {report && (
          <>
            <Section title="Findings">
              {findings.length === 0 ? (
                <p className="flex items-center gap-2 text-[13px] text-success-ink">
                  <CircleCheck className="size-4" />
                  Nothing to fix
                </p>
              ) : (
                <ul>
                  {findings.map((f) => (
                    <FindingRow
                      key={f.id + f.message}
                      finding={f}
                      actions={fixActions}
                      fixBusy={mergedFixBusy}
                    />
                  ))}
                </ul>
              )}
            </Section>

            <Section title="Programs and ports">
              <div className="space-y-2">
                <div className="flex flex-wrap gap-1.5">
                  {report.binaries.map((b) => (
                    <Badge
                      key={b.service_id}
                      variant={b.present ? "secondary" : "destructive"}
                      title={b.path ?? undefined}
                    >
                      {b.role}
                      {b.present ? "" : ", missing"}
                    </Badge>
                  ))}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {report.ports.map((p) => (
                    <Badge
                      key={`${p.port}-${p.label}`}
                      variant={p.listening ? "default" : "secondary"}
                      title={p.note ?? undefined}
                    >
                      {p.port} {p.label}, {p.listening ? "in use" : "free"}
                    </Badge>
                  ))}
                </div>
              </div>
            </Section>
          </>
        )}

        {/* Live supervisor transition log — fed by the `ld://service-*`
            event bus wired up at the app root. Collapsed by default to
            keep the Doctor focused on checks the first time it opens. */}
        <RecentEventsCard />
      </div>
    </div>
  );
}
