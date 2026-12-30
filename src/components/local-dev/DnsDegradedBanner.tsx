import { Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import { useLocalDevStore } from "@/stores/localDevStore";
import { useStackHealth } from "./serviceView";

/**
 * Warn only when `*.tld` genuinely does not resolve.
 *
 * This used to key off the dnsmasq **process status** alone, so it announced
 * "sites may not resolve" while resolution demonstrably worked — including when
 * an existing listener (Homebrew's) served the TLD, or when the cached
 * spec probed a stale port. Resolution is the capability the user cares about;
 * whose process provides it is not this banner's business.
 */
export function DnsDegradedBanner() {
  const dnsProbe = useLocalDevStore((s) => s.dnsProbe);
  const settings = useLocalDevStore((s) => s.settings);
  const setTab = useLocalDevStore((s) => s.setTab);
  const { dns } = useStackHealth();

  // No probe yet means unknown, not broken — do not cry wolf on first paint.
  const broken = !!dnsProbe && dns.kind !== "healthy" && dns.kind !== "adopted";

  const tld = settings.tld || dnsProbe?.tld || "test";
  const port = Number(settings.http_port || 8080);

  const reason = (() => {
    switch (dns.kind) {
      case "port_mismatch":
        return `Your Mac asks port ${dns.resolverPort}, but DNS listens on ${dns.confPort}`;
      case "no_resolver":
        return `${dns.resolverPath} is missing, so your Mac never asks Badami`;
      case "no_binary":
        return "dnsmasq isn't installed";
      case "not_running":
        return "DNS is off";
      default:
        return dnsProbe?.error || "The address check failed";
    }
  })();

  return (
    <NoticeSlot className="px-6 pb-3">
      {broken && (
        <Notice
          tone="warning"
          title={`*.${tld} addresses don't resolve`}
          action={
            <Button size="sm" variant="outline" onClick={() => setTab("services")}>
              <Wrench />
              Fix DNS
            </Button>
          }
        >
          {reason}. Sites still answer at <span className="font-mono">http://127.0.0.1:{port}</span> with a Host
          header.
        </Notice>
      )}
    </NoticeSlot>
  );
}
