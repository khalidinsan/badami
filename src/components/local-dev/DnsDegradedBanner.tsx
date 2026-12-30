import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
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

  if (dns.kind === "healthy" || dns.kind === "adopted") return null;
  // No probe yet means unknown, not broken — do not cry wolf on first paint.
  if (!dnsProbe) return null;

  const tld = settings.tld || dnsProbe.tld || "test";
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
        return dnsProbe.error || "The address check failed";
    }
  })();

  return (
    <div
      role="status"
      className="mx-6 mb-3 flex shrink-0 items-center gap-3 rounded-2xl bg-warning-soft px-4 py-2.5 text-[13px] text-warning-ink"
    >
      <AlertTriangle className="size-4 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="font-semibold">*.{tld} addresses don&apos;t resolve</p>
        <p className="text-xs break-words">
          {reason}. Sites still answer at <span className="font-mono">http://127.0.0.1:{port}</span> with a
          Host header.
        </p>
      </div>
      <Button size="sm" variant="outline" onClick={() => setTab("services")}>
        Fix DNS
      </Button>
    </div>
  );
}
