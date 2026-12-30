import { useState } from "react";
import { ExternalLink, Globe, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/view-state";
import { Tip } from "@/components/ui/tooltip";
import { AddSiteDialog } from "@/components/local-dev/AddSiteDialog";
import { LoadErrorNote } from "@/components/local-dev/LoadErrorNote";
import { cn } from "@/lib/utils";
import { useLocalDevStore } from "@/stores/localDevStore";
import { shortPath } from "./serviceView";

/** Your sites beside the services, to open them. The Sites tab changes them. */
export function SitesCard() {
  const sitesResult = useLocalDevStore((s) => s.sitesResult);
  const error = useLocalDevStore((s) => s.loadErrors.sites);
  const listSites = useLocalDevStore((s) => s.listSites);
  const openSiteUrl = useLocalDevStore((s) => s.openSiteUrl);
  const setTab = useLocalDevStore((s) => s.setTab);
  const nginxRunning = useLocalDevStore((s) =>
    s.services.some((x) => x.id === "nginx" && x.status.status === "running"),
  );
  const [adding, setAdding] = useState(false);
  const sites = sitesResult?.sites ?? [];

  return (
    <section className="surface-card px-[18px] pt-4 pb-3" aria-label="Sites">
      <div className="mb-1 flex min-h-8 items-center gap-3 text-[13px] font-semibold text-blue-ink">
        <h2 className="flex-1 font-display text-[17px] text-foreground">Sites</h2>
        {sites.length > 0 && (
          <button type="button" className="rounded-md hover:underline" onClick={() => setTab("sites")}>
            Manage
          </button>
        )}
        <button type="button" className="rounded-md hover:underline" onClick={() => setAdding(true)}>
          Add site
        </button>
      </div>

      {!sitesResult ? (
        error ? (
          <LoadErrorNote title="Couldn't load your sites" error={error} onRetry={() => void listSites()} />
        ) : (
          <div className="space-y-4 py-3" role="status" aria-label="Loading sites">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-9 w-full" />
            ))}
          </div>
        )
      ) : sites.length === 0 ? (
        <EmptyState
          compact
          icon={Globe}
          title="No sites yet"
          description="Add one project, or a folder that holds many."
        />
      ) : (
        <ul className="-mr-2 max-h-[560px] overflow-y-auto pr-2">
          {sites.map((site) => {
            const host = `${site.name}.${site.tld}`;
            return (
              <li key={`${site.kind}:${site.name}:${site.path}`} className="flex min-h-14 items-center gap-3 py-2">
                <Globe
                  aria-hidden
                  className={cn("size-4 shrink-0 transition-colors", nginxRunning ? "text-blue-ink" : "text-ink-2")}
                />
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-1.5 text-sm font-medium">
                    <span className="truncate">{host}</span>
                    {site.secured && (
                      <Lock className="size-3 shrink-0 text-success-ink" aria-label="Uses HTTPS" />
                    )}
                  </p>
                  <p className="truncate text-xs text-muted-foreground" title={site.path}>
                    {shortPath(site.path)}
                    {site.isolated && site.php_version && `, PHP ${site.php_version}`}
                  </p>
                </div>
                <Tip label={nginxRunning ? `Open ${host}` : "nginx is off, so the site won't answer"}>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`Open ${host}`}
                    onClick={() => void openSiteUrl(site.name)}
                  >
                    <ExternalLink />
                  </Button>
                </Tip>
              </li>
            );
          })}
        </ul>
      )}
      {adding && <AddSiteDialog mode="link" onClose={() => setAdding(false)} />}
    </section>
  );
}
