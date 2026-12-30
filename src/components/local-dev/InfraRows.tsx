import type { ReactNode } from "react";
import { Globe, Link2, Network, RotateCw, Stethoscope, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { StatusPill } from "@/components/ui/status-pill";
import { Tip } from "@/components/ui/tooltip";
import { IconPlate } from "@/components/local-dev/ServiceRow";
import { confirmAction } from "@/lib/confirm";
import { useLocalDevStore } from "@/stores/localDevStore";
import { DEFAULT_LOCAL_DEV_SETTINGS } from "@/types/localDev";
import { useServiceView, useStackHealth } from "./serviceView";
import type { ServiceStatusReport } from "@/types/localDev";

/**
 * DNS and the web address.
 *
 * Neither is a daily service. DNS is set up once and dnsmasq outlives the app,
 * so it gets a state with one next action instead of a switch. The port is a
 * standing property of the install too.
 */
export function InfraRows() {
  const dnsmasq = useLocalDevStore((s) => s.services.find((x) => x.id === "dnsmasq"));
  return (
    <>
      <DnsRow busyPill={dnsmasq && <DnsBusyPill service={dnsmasq} />} />
      <AddressRow />
    </>
  );
}

/** Shown only while something runs on dnsmasq. */
function DnsBusyPill({ service }: { service: ServiceStatusReport }) {
  const view = useServiceView(service);
  return <StatusPill tone={view.tone}>{view.label}</StatusPill>;
}

function Row({
  icon,
  on,
  title,
  caption,
  pill,
  children,
}: {
  icon: typeof Network;
  on: boolean;
  title: string;
  caption: string;
  pill?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-1.5 py-2">
      <IconPlate icon={icon} on={on} />
      <div className="min-w-32 flex-1">
        <p className="truncate text-sm font-medium">{title}</p>
        <p className="truncate text-xs text-muted-foreground" title={caption}>
          {caption}
        </p>
      </div>
      {pill}
      <div className="flex items-center gap-1.5">{children}</div>
    </div>
  );
}

function DnsRow({ busyPill }: { busyPill: ReactNode }) {
  const settings = useLocalDevStore((s) => s.settings);
  const sitesResult = useLocalDevStore((s) => s.sitesResult);
  const probed = useLocalDevStore((s) => s.dnsProbe !== null);
  const busy = useLocalDevStore(
    (s) =>
      !!s.serviceBusy.dnsmasq || (!!s.run?.ids.includes("dnsmasq") && !s.run.settled.includes("dnsmasq")),
  );
  const fixing = useLocalDevStore((s) => !!s.fixBusy.dns);
  const stackBusy = useLocalDevStore((s) => s.stackBusy);
  const startService = useLocalDevStore((s) => s.startService);
  const restartService = useLocalDevStore((s) => s.restartService);
  const fixDnsPortMismatch = useLocalDevStore((s) => s.fixDnsPortMismatch);
  const probeDns = useLocalDevStore((s) => s.probeDns);
  const setTab = useLocalDevStore((s) => s.setTab);
  const { dns } = useStackHealth();

  const tld = settings.tld || sitesResult?.tld || DEFAULT_LOCAL_DEV_SETTINGS.tld;
  const loopback = settings.loopback || sitesResult?.loopback || DEFAULT_LOCAL_DEV_SETTINGS.loopback;
  const ok = dns.kind === "healthy" || dns.kind === "adopted";
  const waiting = busy || fixing || stackBusy;

  const caption = (() => {
    switch (dns.kind) {
      case "healthy":
        return `*.${tld} goes to ${loopback}`;
      case "adopted":
        return `*.${tld} already works through another program`;
      case "port_mismatch":
        return `Your Mac asks port ${dns.resolverPort}, but DNS listens on ${dns.confPort}`;
      case "not_running":
        return "Off, so site addresses don't resolve";
      case "no_resolver":
        return `${dns.resolverPath} is missing`;
      case "no_binary":
        return "dnsmasq isn't installed";
      default:
        return `*.${tld} doesn't resolve yet`;
    }
  })();

  const withProbe = async (action: Promise<unknown>) => {
    await action;
    await probeDns();
  };

  return (
    <Row
      icon={Network}
      on={ok}
      title="DNS"
      caption={caption}
      pill={
        busy ? (
          busyPill
        ) : fixing ? (
          <StatusPill tone="working">Repairing</StatusPill>
        ) : ok ? (
          <StatusPill tone="ok">Working</StatusPill>
        ) : dns.kind === "not_running" ? (
          <StatusPill tone="idle">Stopped</StatusPill>
        ) : !probed ? (
          <StatusPill tone="working">Checking</StatusPill>
        ) : (
          <StatusPill tone="failed">Needs a fix</StatusPill>
        )
      }
    >
      {dns.kind === "port_mismatch" && (
        <Button
          size="sm"
          disabled={waiting}
          loading={fixing}
          onClick={() => void fixDnsPortMismatch()}
        >
          <Wrench />
          {fixing ? "Repairing" : "Repair DNS"}
        </Button>
      )}
      {dns.kind === "not_running" && (
        <Button
          size="sm"
          variant="secondary"
          disabled={waiting}
          onClick={() => void withProbe(startService("dnsmasq"))}
        >
          Start DNS
        </Button>
      )}
      {dns.kind === "no_resolver" && (
        <Button
          size="sm"
          onClick={() => setTab("settings")}
        >
          <Wrench />
          Set up DNS
        </Button>
      )}
      {dns.kind === "no_binary" && (
        <Button size="sm" variant="secondary" onClick={() => setTab("settings")}>
          Add a version
        </Button>
      )}
      {(dns.kind === "healthy" || dns.kind === "unknown") && (
        <Tip label="Restart DNS">
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Restart DNS"
            disabled={waiting}
            onClick={() => void withProbe(restartService("dnsmasq"))}
          >
            <RotateCw />
          </Button>
        </Tip>
      )}
      {!ok && (
        <Button size="sm" variant="ghost" onClick={() => setTab("doctor")}>
          <Stethoscope />
          Diagnose
        </Button>
      )}
    </Row>
  );
}

function AddressRow() {
  const settings = useLocalDevStore((s) => s.settings);
  const sitesResult = useLocalDevStore((s) => s.sitesResult);
  const bootstrapStatus = useLocalDevStore((s) => s.bootstrapStatus);
  const applying = useLocalDevStore((s) => s.settingsBusy);
  const applyHttpPort = useLocalDevStore((s) => s.applyHttpPort);

  const loopback = settings.loopback || sitesResult?.loopback || DEFAULT_LOCAL_DEV_SETTINGS.loopback;
  // The generated conf is the truth about what nginx serves; the setting is only
  // an intent that may not have been applied yet.
  const port = bootstrapStatus?.nginx_listen_port ?? Number(sitesResult?.http_port ?? 8080);
  const short = port === 80;

  const usePort80 = async () => {
    const confirmed = await confirmAction({
      title: "Use port 80?",
      description: `Addresses work without :${port}. Badami writes the configs again and restarts nginx if it is running.`,
      icon: Globe,
      confirmLabel: "Use port 80",
      body: (
        <Notice tone="blue" title="macOS asks for your password" className="text-left">
          Each time nginx starts, until you add the port 80 helper in Settings.
        </Notice>
      ),
    });
    if (confirmed) await applyHttpPort(80);
  };

  return (
    <Row
      icon={Link2}
      on={short}
      title="Web address"
      caption={
        short
          ? `${loopback}, port 80. Addresses need no port number.`
          : `${loopback}, port ${port}. Addresses end in :${port}.`
      }
    >
      <Button
        size="sm"
        variant="ghost"
        loading={applying}
        onClick={() => (short ? void applyHttpPort(8080) : void usePort80())}
      >
        {applying ? "Applying the port" : `Use port ${short ? 8080 : 80}`}
      </Button>
    </Row>
  );
}
