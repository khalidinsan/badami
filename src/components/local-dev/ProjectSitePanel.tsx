import { useCallback, useEffect, useRef, useState } from "react";
import {
  ExternalLink,
  Globe,
  Link2,
  Loader2,
  Lock,
  RefreshCw,
  Unlink,
  Code2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
import { LoadErrorNote } from "@/components/local-dev/LoadErrorNote";
import { useTabActive } from "@/components/layout/TabActive";
import { getSitesByProject } from "@/db/queries/localDev";
import { useLocalDevStore } from "@/stores/localDevStore";
import type { LocalDevSiteRow } from "@/types/db";
import type { SiteInfo } from "@/types/localDev";
import { errorText } from "@/lib/errors";
import { isMacOS } from "@/lib/platform";
import { cn } from "@/lib/utils";

interface ProjectSitePanelProps {
  projectId: string;
}

/**
 * Project detail: local_dev_sites linked via project_id.
 * Open URL, show PHP version, link/unlink runtime sites.
 */
export function ProjectSitePanel({ projectId }: ProjectSitePanelProps) {
  const sitesResult = useLocalDevStore((s) => s.sitesResult);
  const sitesError = useLocalDevStore((s) => s.loadErrors.sites);
  /** False while the status is unknown */
  const nginxStopped = useLocalDevStore((s) =>
    s.services.some((x) => x.id === "nginx" && x.status.status !== "running"),
  );
  const listSites = useLocalDevStore((s) => s.listSites);
  const openSiteUrl = useLocalDevStore((s) => s.openSiteUrl);
  const linkSiteToProject = useLocalDevStore((s) => s.linkSiteToProject);
  const refreshStatus = useLocalDevStore((s) => s.refreshStatus);
  const { isActive } = useTabActive();

  /** Null until the first successful load */
  const [linked, setLinked] = useState<LocalDevSiteRow[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [linkBusy, setLinkBusy] = useState(false);
  const [pickSite, setPickSite] = useState<string>("");
  const latestLoad = useRef(0);

  const reload = useCallback(async () => {
    if (!isMacOS()) return;
    const load = ++latestLoad.current;
    setRefreshing(true);
    // Local Dev may not have been opened yet, and only it polls the status.
    void refreshStatus();
    try {
      const [rows] = await Promise.all([
        getSitesByProject(projectId),
        listSites(),
      ]);
      if (load !== latestLoad.current) return;
      setLinked(rows);
      setError(null);
    } catch (err) {
      if (load === latestLoad.current) setError(err);
    } finally {
      if (load === latestLoad.current) setRefreshing(false);
    }
  }, [listSites, refreshStatus, projectId]);

  useEffect(() => {
    setLinked(null);
  }, [projectId]);

  // Sites can change in Local Dev while this tab is hidden.
  useEffect(() => {
    if (isActive) void reload();
  }, [reload, isActive]);

  // A leftover config without a folder behind it is listed with an empty path.
  const servedSites = (sitesResult?.sites ?? []).filter((s) => s.path !== "");
  const availableToLink = servedSites.filter(
    (s) => !linked?.some((row) => row.name === s.name && row.tld === s.tld),
  );

  const handleLink = async () => {
    if (!pickSite) return;
    const site = servedSites.find((s) => `${s.name}::${s.path}` === pickSite);
    if (!site) return;
    setLinkBusy(true);
    if (!(await linkSiteToProject(site, projectId)).error) {
      setPickSite("");
      await reload();
    }
    setLinkBusy(false);
  };

  const handleUnlink = async (row: LocalDevSiteRow) => {
    setLinkBusy(true);
    const asInfo: SiteInfo = {
      name: row.name,
      tld: row.tld,
      url: `http://${row.name}.${row.tld}`,
      path: row.path,
      kind: row.kind,
      php_version: row.php_version,
      isolated: !!row.php_version,
      secured: row.secured === 1,
      conf_path: null,
      park_path: null,
    };
    if (!(await linkSiteToProject(asInfo, null)).error) await reload();
    setLinkBusy(false);
  };

  if (!isMacOS()) {
    return (
      <div className="flex flex-col items-center justify-center py-12 text-center">
        <Globe className="mb-2 h-8 w-8 text-muted-foreground/30" />
        <p className="text-sm text-muted-foreground">
          Local Dev sites are available on macOS only.
        </p>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/40 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium">Local sites</span>
          {!!linked?.length && (
            <Badge variant="secondary" className="h-5 px-1.5 text-[10px]">
              {linked.length}
            </Badge>
          )}
          {/* Same honesty as the Sites tab: with nginx down these URLs refuse
              connections, so say it rather than letting Open look functional. */}
          {!!linked?.length && nginxStopped && (
            <Badge
              variant="outline"
              className="h-5 px-1.5 text-[10px] border-amber-500/40 text-amber-700 dark:text-amber-400"
            >
              nginx stopped
            </Badge>
          )}
        </div>
        <Button
          size="sm"
          variant="ghost"
          className="h-8 gap-1.5 text-xs"
          disabled={refreshing}
          onClick={() => void reload()}
        >
          <RefreshCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin")} />
          Refresh
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-auto p-4">
        {linked && error !== null && (
          <div className="mb-4">
            <LoadErrorNote
              title="Couldn't refresh the linked sites"
              error={errorText(error)}
              onRetry={() => void reload()}
            />
          </div>
        )}
        {!linked ? (
          error !== null ? (
            <ErrorState
              title="Couldn't load the linked sites"
              error={error}
              onRetry={() => void reload()}
            />
          ) : (
            <LoadingState label="Loading sites..." />
          )
        ) : linked.length === 0 ? (
          <EmptyState
            icon={Globe}
            title="No linked local sites"
            description="Link a site from Local Dev to open it and see its PHP version here."
          />
        ) : (
          <div className="overflow-hidden rounded-xl border border-border/60">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-border/50 bg-muted/40 text-[10px] uppercase tracking-wider text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">Site</th>
                  <th className="px-3 py-2 font-medium">Kind</th>
                  <th className="px-3 py-2 font-medium">PHP</th>
                  <th className="px-3 py-2 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {linked.map((row) => {
                  const live = servedSites.find((s) => s.name === row.name && s.tld === row.tld);
                  // Only a list that loaded can say a site is gone.
                  const gone = !!sitesResult && !sitesError && !live;
                  const phpVersion = live
                    ? live.isolated
                      ? live.php_version
                      : null
                    : row.php_version;
                  return (
                    <tr
                      key={row.id}
                      className="border-b border-border/30 last:border-0"
                    >
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-1.5 font-medium">
                          {(live ? live.secured : row.secured === 1) && !gone && (
                            <Lock
                              className="h-3 w-3 shrink-0 text-emerald-600"
                              aria-label="HTTPS"
                            />
                          )}
                          {row.name}.{row.tld}
                        </div>
                        <div className="truncate font-mono text-[10px] text-muted-foreground">
                          {row.path}
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <Badge
                          variant="outline"
                          className={cn(
                            "h-5 text-[10px]",
                            gone && "border-amber-500/40 text-amber-700 dark:text-amber-400",
                          )}
                        >
                          {gone ? "No longer served" : (live?.kind ?? row.kind)}
                        </Badge>
                      </td>
                      <td className="px-3 py-2.5">
                        {phpVersion ? (
                          <Badge variant="secondary" className="h-5 gap-1 text-[10px]">
                            <Code2 className="h-2.5 w-2.5" />
                            {phpVersion}
                          </Badge>
                        ) : (
                          <span className="text-muted-foreground">default</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex flex-wrap justify-end gap-1">
                          {!gone && (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 gap-1 px-2 text-[11px]"
                              onClick={() => void openSiteUrl(row.name)}
                            >
                              <ExternalLink className="h-3 w-3" />
                              Open
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 gap-1 px-2 text-[11px] text-destructive"
                            disabled={linkBusy}
                            onClick={() => void handleUnlink(row)}
                          >
                            <Unlink className="h-3 w-3" />
                            Unlink
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Link another runtime site to this project */}
        <div className="mt-4 rounded-xl border border-border/60 bg-card p-3">
          <p className="mb-2 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            Link site to this project
          </p>
          {!sitesResult ? (
            sitesError ? (
              <LoadErrorNote
                title="Couldn't read the sites from Local Dev"
                error={sitesError}
                onRetry={() => void reload()}
              />
            ) : (
              <p className="text-xs text-muted-foreground">Looking for sites...</p>
            )
          ) : availableToLink.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {servedSites.length === 0
                ? "No Local Dev sites discovered yet. Open Local Dev → Sites to park a folder."
                : "All discovered sites are already linked here."}
            </p>
          ) : (
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-[200px] flex-1">
                <Select value={pickSite} onValueChange={setPickSite}>
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue placeholder="Choose a site…" />
                  </SelectTrigger>
                  <SelectContent>
                    {availableToLink.map((s) => (
                      <SelectItem
                        key={`${s.name}:${s.path}`}
                        value={`${s.name}::${s.path}`}
                        className="text-xs"
                      >
                        {s.name}.{s.tld} · {s.kind}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <Button
                size="sm"
                className="h-8 gap-1.5 text-xs"
                disabled={!pickSite || linkBusy}
                onClick={() => void handleLink()}
              >
                {linkBusy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Link2 className="h-3.5 w-3.5" />
                )}
                Link
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
