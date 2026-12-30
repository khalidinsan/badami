import { useCallback, useEffect, useRef, useState } from "react";
import { Ellipsis, ExternalLink, Globe, Link2, Lock, Unlink } from "lucide-react";
import { AnimatePresence } from "framer-motion";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { MenuDef } from "@/components/ui/menu";
import { ListRow, RefreshIcon } from "@/components/ui/motion";
import { NoticeSlot } from "@/components/ui/notice";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
import { LoadErrorNote, LoadingLine } from "@/components/local-dev/LoadErrorNote";
import { useTabActive } from "@/components/layout/TabActive";
import { getSitesByProject } from "@/db/queries/localDev";
import { useLocalDevStore } from "@/stores/localDevStore";
import type { LocalDevSiteRow } from "@/types/db";
import type { SiteInfo } from "@/types/localDev";
import { errorText } from "@/lib/errors";
import { isMacOS } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { shortPath } from "./serviceView";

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
      const [rows] = await Promise.all([getSitesByProject(projectId), listSites()]);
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
  const availableToLink = servedSites.filter((s) => !linked?.some((row) => row.name === s.name && row.tld === s.tld));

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
    return <EmptyState icon={Globe} title="Local sites need a Mac" description="Local Dev only works on macOS." />;
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2 px-6 py-3">
        <h2 className="font-display text-[17px] font-semibold">Local sites</h2>
        {!!linked?.length && <Badge variant="secondary">{linked.length}</Badge>}
        {/* With nginx down these addresses refuse connections, so say it rather
            than letting Open look functional. */}
        {!!linked?.length && nginxStopped && <StatusPill tone="slow">nginx is off</StatusPill>}
        <Button size="sm" variant="ghost" className="ml-auto" disabled={refreshing} onClick={() => void reload()}>
          <RefreshIcon busy={refreshing} />
          {refreshing ? "Refreshing" : "Refresh"}
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-auto px-6 pt-1 pb-24">
        <NoticeSlot className="pb-4">
          {linked && error !== null && (
            <LoadErrorNote
              stale
              title="Couldn't refresh the linked sites"
              error={errorText(error)}
              onRetry={() => void reload()}
            />
          )}
        </NoticeSlot>
        {!linked ? (
          error !== null ? (
            <ErrorState title="Couldn't load the linked sites" error={error} onRetry={() => void reload()} />
          ) : (
            <LoadingState label="Loading sites" />
          )
        ) : linked.length === 0 ? (
          <EmptyState
            icon={Globe}
            title="No linked local sites"
            description="Link a site from Local Dev to open it and see its PHP version here."
          />
        ) : (
          <div role="list" className="surface-card px-[18px] py-1.5">
            <AnimatePresence initial={false}>
              {linked.map((row) => {
                const live = servedSites.find((s) => s.name === row.name && s.tld === row.tld);
                // Only a list that loaded can say a site is gone.
                const gone = !!sitesResult && !sitesError && !live;
                const phpVersion = live ? (live.isolated ? live.php_version : null) : row.php_version;
                const menu = (): MenuDef => ({
                  header: {
                    lead: Globe,
                    title: `${row.name}.${row.tld}`,
                    subtitle: gone ? "No longer served" : shortPath(row.path),
                  },
                  groups: [
                    {
                      items: [
                        !gone && { label: "Open", icon: ExternalLink, onSelect: () => void openSiteUrl(row.name) },
                      ],
                    },
                  ],
                  danger: [
                    {
                      label: "Unlink from project",
                      icon: Unlink,
                      disabled: linkBusy,
                      onSelect: () => void handleUnlink(row),
                    },
                  ],
                });
                return (
                  <ListRow key={row.id} className="border-t border-border first:border-0">
                    <ContextMenu>
                      <ContextMenuTrigger asChild>
                        <div role="listitem" className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-1.5 py-2">
                          <Globe
                            aria-hidden
                            className={cn("size-4 shrink-0", gone || nginxStopped ? "text-ink-2" : "text-blue-ink")}
                          />
                          <div className="min-w-40 flex-1">
                            <p className="flex items-center gap-1.5 text-sm font-medium">
                              <span className="truncate">
                                {row.name}.{row.tld}
                              </span>
                              {(live ? live.secured : row.secured === 1) && !gone && (
                                <Lock className="size-3 shrink-0 text-success-ink" aria-label="HTTPS" />
                              )}
                            </p>
                            <p className="truncate text-xs text-muted-foreground" title={row.path}>
                              <span className="font-mono">{shortPath(row.path)}</span>
                              {phpVersion ? `, PHP ${phpVersion}` : ", default PHP"}
                            </p>
                          </div>
                          <Badge variant={gone ? "warning" : "secondary"}>
                            {gone ? "No longer served" : (live?.kind ?? row.kind) === "linked" ? "Linked" : "Parked"}
                          </Badge>
                          <div className="flex gap-1">
                            {!gone && (
                              <Button size="sm" variant="secondary" onClick={() => void openSiteUrl(row.name)}>
                                <ExternalLink />
                                Open
                              </Button>
                            )}
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button size="icon-sm" variant="ghost" aria-label={`More for ${row.name}.${row.tld}`}>
                                  <Ellipsis />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end" menu={menu} />
                            </DropdownMenu>
                          </div>
                        </div>
                      </ContextMenuTrigger>
                      <ContextMenuContent menu={menu} />
                    </ContextMenu>
                  </ListRow>
                );
              })}
            </AnimatePresence>
          </div>
        )}

        {/* Link another runtime site to this project */}
        <div className="surface-card mt-4 space-y-2.5 p-[18px]">
          <h3 className="text-sm font-semibold">Link a site to this project</h3>
          {!sitesResult ? (
            sitesError ? (
              <LoadErrorNote
                title="Couldn't read the sites from Local Dev"
                error={sitesError}
                onRetry={() => void reload()}
              />
            ) : (
              <LoadingLine>Looking for sites</LoadingLine>
            )
          ) : availableToLink.length === 0 ? (
            <p className="text-[13px] text-muted-foreground">
              {servedSites.length === 0
                ? "There are no local sites yet. Add one in Local Dev, on the Sites tab."
                : "Every local site is already linked here."}
            </p>
          ) : (
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-[200px] flex-1">
                <Select value={pickSite} onValueChange={setPickSite}>
                  <SelectTrigger aria-label="Site" className="w-full">
                    <SelectValue placeholder="Choose a site" />
                  </SelectTrigger>
                  <SelectContent>
                    {availableToLink.map((s) => (
                      <SelectItem
                        key={`${s.name}:${s.path}`}
                        value={`${s.name}::${s.path}`}
                        icon={Globe}
                        sub={shortPath(s.path)}
                      >
                        {s.name}.{s.tld}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <Button disabled={!pickSite} loading={linkBusy} onClick={() => void handleLink()}>
                <Link2 />
                {linkBusy ? "Saving" : "Link site"}
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
