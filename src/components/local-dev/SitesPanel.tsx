import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence } from "framer-motion";
import { Ellipsis, ExternalLink, FolderMinus, FolderOpen, FolderPlus, Globe, Play, Plus, RotateCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Collapse, ListRow, RefreshIcon } from "@/components/ui/motion";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Tip } from "@/components/ui/tooltip";
import { EmptyState } from "@/components/ui/view-state";
import { AddSiteDialog, type AddSiteMode } from "@/components/local-dev/AddSiteDialog";
import { LoadErrorNote } from "@/components/local-dev/LoadErrorNote";
import { PhpVersionItems, VersionPlate } from "@/components/local-dev/PhpVersionItems";
import { IconPlate } from "@/components/local-dev/ServiceRow";
import { getSites } from "@/db/queries/localDev";
import { confirmAction } from "@/lib/confirm";
import { useOpenIntent } from "@/lib/openIntent";
import { cn } from "@/lib/utils";
import { isStackBusy, parkActionKey, siteActionKey, SITE_ACTION_NGINX, useLocalDevStore } from "@/stores/localDevStore";
import { useProjectStore } from "@/stores/projectStore";
import { DEFAULT_LOCAL_DEV_SETTINGS, type SiteInfo } from "@/types/localDev";
import { orThrow, siteMenu } from "./menus";
import { shortPath } from "./serviceView";

/** Sentinel for "no isolation" — Select cannot hold an empty string value. */
const PHP_DEFAULT = "__default__";

/** Project of each site by address, null while it isn't known. */
function useSiteProjects() {
  const sitesResult = useLocalDevStore((s) => s.sitesResult);
  const [projects, setProjects] = useState<Record<string, string | null> | null>(null);
  const load = useCallback(async () => {
    try {
      const rows = await getSites();
      setProjects(Object.fromEntries(rows.map((row) => [`${row.name}.${row.tld}`, row.project_id])));
    } catch (err) {
      console.error("reading the projects of the sites failed", err);
      setProjects(null);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load, sitesResult]);
  useEffect(() => {
    void useProjectStore.getState().loadProjects();
  }, []);
  return { projects, reload: load };
}

export function SitesPanel() {
  const sitesResult = useLocalDevStore((s) => s.sitesResult);
  /** List fetch only — must never disable row actions. */
  const sitesLoading = useLocalDevStore((s) => s.sitesLoading);
  /** Keyed per action, so parking a path leaves every other row usable. */
  const siteBusy = useLocalDevStore((s) => s.siteBusy);
  const services = useLocalDevStore((s) => s.services);
  const listSites = useLocalDevStore((s) => s.listSites);
  const unparkPath = useLocalDevStore((s) => s.unparkPath);
  const reloadNginx = useLocalDevStore((s) => s.reloadNginx);
  const startGroup = useLocalDevStore((s) => s.startGroup);
  const stackBusy = useLocalDevStore(isStackBusy);
  const sitesError = useLocalDevStore((s) => s.loadErrors.sites);

  const [adding, setAdding] = useState<AddSiteMode | null>(null);
  const siteProjects = useSiteProjects();

  useEffect(() => {
    void listSites();
  }, [listSites]);

  /** The site that was asked for in the chat, or was just added */
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const highlightedRow = useRef<HTMLDivElement>(null);
  const freshSite = useLocalDevStore((s) => s.freshSite);
  useEffect(() => {
    if (!freshSite) return;
    setHighlighted(freshSite);
    useLocalDevStore.setState({ freshSite: null });
  }, [freshSite]);
  useOpenIntent("local-dev", (intent) => {
    if (intent.type === "open") setHighlighted(intent.id);
  });
  useEffect(() => {
    if (!highlighted || !sitesResult) return;
    highlightedRow.current?.scrollIntoView({ block: "center" });
    const timer = setTimeout(() => setHighlighted(null), 3000);
    return () => clearTimeout(timer);
  }, [highlighted, sitesResult]);

  const sites = sitesResult?.sites ?? [];
  const parkPaths = sitesResult?.park_paths ?? [];
  const nginx = services.find((s) => s.id === "nginx");
  const nginxRunning = nginx?.status.status === "running";
  const reloading = !!siteBusy[SITE_ACTION_NGINX];

  const confirmUnpark = async (path: string) => {
    const count = sites.filter((s) => s.kind === "parked" && s.park_path === path).length;
    await confirmAction({
      title: `Unpark ${shortPath(path)}?`,
      description: `${
        count === 0
          ? "No sites are served from it right now."
          : `${count} site${count === 1 ? " stops" : "s stop"} being served.`
      } The folder and its files stay where they are.`,
      icon: FolderMinus,
      confirmLabel: "Unpark folder",
      cancelLabel: "Keep it",
      destructive: true,
      run: () => orThrow(unparkPath(path)),
      runningLabel: "Unparking",
      failedTitle: "Couldn't unpark the folder",
    });
  };

  return (
    <div className="h-full overflow-y-auto px-6 pt-1 pb-24">
      <div className="flex flex-col gap-4">
        <div>
          {/* With nginx down, every address below refuses connections. */}
          <NoticeSlot className="pb-3">
            {nginx && !nginxRunning && sites.length > 0 && (
              <Notice
                tone="warning"
                title="nginx is off, so your sites won't open"
                action={
                  <Button size="sm" variant="outline" loading={stackBusy} onClick={() => void startGroup("web")}>
                    <Play />
                    {stackBusy ? "Services are changing" : "Start web services"}
                  </Button>
                }
              />
            )}
          </NoticeSlot>
          <NoticeSlot className="pb-3">
            {sitesError && sitesResult && (
              <LoadErrorNote
                stale
                title="Couldn't refresh the sites. This list may be old."
                error={sitesError}
                onRetry={() => void listSites()}
              />
            )}
          </NoticeSlot>
          <section className="surface-card px-[18px] pt-4 pb-3" aria-label="Sites">
            <div className="mb-1 flex flex-wrap items-center gap-2">
              <div className="min-w-40 flex-1">
                <h2 className="font-display text-[17px] font-semibold">Sites</h2>
                {sitesResult && (
                  <p className="text-xs text-muted-foreground">
                    {sites.length} site{sites.length === 1 ? "" : "s"} on *.{sitesResult.tld}, port{" "}
                    {sitesResult.http_port}
                  </p>
                )}
              </div>
              <Tip label="Refresh the sites">
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={sitesLoading ? "Refreshing the sites" : "Refresh the sites"}
                  disabled={sitesLoading}
                  onClick={() => void listSites()}
                >
                  <RefreshIcon busy={sitesLoading} />
                </Button>
              </Tip>
              {/* `ld_reload_nginx` refuses without a live master pid. */}
              {nginxRunning && (
                <Tip label="Reads the site configs again without dropping connections">
                  <Button size="sm" variant="ghost" loading={reloading} onClick={() => void reloadNginx()}>
                    <RotateCw />
                    {reloading ? "Reloading nginx" : "Reload nginx"}
                  </Button>
                </Tip>
              )}
              <Button size="sm" variant="outline" onClick={() => setAdding("park")}>
                <FolderPlus />
                Park folder
              </Button>
              <Button size="sm" onClick={() => setAdding("link")}>
                <Plus />
                Add site
              </Button>
            </div>

            {!sitesResult ? (
              sitesError ? (
                <LoadErrorNote title="Couldn't load your sites" error={sitesError} onRetry={() => void listSites()} />
              ) : (
                <div className="space-y-4 py-3" role="status" aria-label="Loading sites">
                  {[0, 1, 2, 3].map((i) => (
                    <Skeleton key={i} className="h-10 w-full" />
                  ))}
                </div>
              )
            ) : sites.length === 0 ? (
              <EmptyState
                art="localdev"
                title="No sites yet"
                description="Add one project, or a folder full of them."
                action={
                  <div className="flex flex-wrap justify-center gap-2">
                    <Button onClick={() => setAdding("link")}>
                      <Plus />
                      Add site
                    </Button>
                    <Button variant="secondary" onClick={() => setAdding("park")}>
                      Park folder
                    </Button>
                  </div>
                }
              />
            ) : (
              <div role="list">
                <AnimatePresence initial={false}>
                  {sites.map((site) => (
                    <ListRow key={`${site.kind}:${site.name}:${site.path}`}>
                      <SiteRow
                        site={site}
                        live={nginxRunning}
                        highlighted={site.name === highlighted}
                        rowRef={site.name === highlighted ? highlightedRow : undefined}
                        projectId={
                          siteProjects.projects
                            ? (siteProjects.projects[`${site.name}.${site.tld}`] ?? null)
                            : undefined
                        }
                        onLinked={() => void siteProjects.reload()}
                      />
                    </ListRow>
                  ))}
                </AnimatePresence>
              </div>
            )}
          </section>
        </div>

        <Collapse open={parkPaths.length > 0}>
          <section className="surface-card px-[18px] pt-4 pb-3" aria-label="Parked folders">
            <h2 className="font-display text-[17px] font-semibold">Parked folders</h2>
            <p className="text-xs text-muted-foreground">Every project in these folders is a site.</p>
            <div role="list" className="mt-1">
              <AnimatePresence initial={false}>
                {parkPaths.map((path) => {
                  const busy = !!siteBusy[parkActionKey(path)];
                  return (
                    <ListRow key={path}>
                      <div role="listitem" className="flex min-h-12 items-center gap-3">
                        <FolderOpen className="size-4 shrink-0 text-ink-2" aria-hidden />
                        <span className="min-w-0 flex-1 truncate font-mono text-xs" title={path}>
                          {shortPath(path)}
                        </span>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="text-danger-ink"
                          loading={busy}
                          onClick={() => void confirmUnpark(path)}
                        >
                          {busy ? "Unparking" : "Unpark"}
                        </Button>
                      </div>
                    </ListRow>
                  );
                })}
              </AnimatePresence>
            </div>
          </section>
        </Collapse>

        {sitesResult?.notes && sitesResult.notes.length > 0 && (
          <ul className="list-inside list-disc px-1 text-xs text-muted-foreground">
            {sitesResult.notes.slice(0, 4).map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        )}
      </div>

      {adding && <AddSiteDialog mode={adding} onClose={() => setAdding(null)} />}
    </div>
  );
}

function SiteRow({
  site,
  live,
  highlighted,
  rowRef,
  projectId,
  onLinked,
}: {
  site: SiteInfo;
  live: boolean;
  highlighted: boolean;
  rowRef?: React.Ref<HTMLDivElement>;
  projectId: string | null | undefined;
  onLinked: () => void;
}) {
  const busy = useLocalDevStore((s) => !!s.siteBusy[siteActionKey(site.name)]);
  const discovery = useLocalDevStore((s) => s.discovery);
  const setSitePhp = useLocalDevStore((s) => s.setSitePhp);
  const secureSite = useLocalDevStore((s) => s.secureSite);
  const unsecureSite = useLocalDevStore((s) => s.unsecureSite);
  const openSiteUrl = useLocalDevStore((s) => s.openSiteUrl);
  const defaultPhp = useLocalDevStore(
    (s) => s.settings.default_php_version || DEFAULT_LOCAL_DEV_SETTINGS.default_php_version,
  );

  const installedPhp = useMemo(
    () => (discovery?.badami?.php_versions ?? []).filter((v) => v.available).map((v) => v.version),
    [discovery],
  );
  const host = `${site.name}.${site.tld}`;
  const ownPhp = site.isolated ? site.php_version : null;
  // Isolating to a missing version is refused, so only the site's current one
  // may be uninstalled.
  const phpChoices = Array.from(new Set([...installedPhp, ...(ownPhp ? [ownPhp] : [])]));

  const menu = () => siteMenu(site, { projectId, busy, onLinked });

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          role="listitem"
          ref={rowRef}
          className={cn(
            "-mx-2 flex min-h-[60px] flex-wrap items-center gap-x-3 gap-y-2 rounded-xl px-2 py-2",
            highlighted && "motion-glow",
          )}
        >
          <IconPlate icon={Globe} on={live} />
          <div className="min-w-36 flex-1">
            <p className="flex items-center gap-2 text-sm font-medium">
              <span className="truncate" title={site.url}>
                {host}
              </span>
              {site.kind === "linked" && <Badge variant="secondary">Linked</Badge>}
            </p>
            {busy ? (
              <p role="status" className="flex items-center gap-1.5 text-xs text-ink-2">
                <Spinner className="size-3 text-primary" />
                Updating
              </p>
            ) : (
              <p className="truncate font-mono text-xs text-muted-foreground" title={site.path}>
                {shortPath(site.path)}
              </p>
            )}
          </div>

          {/* In one piece, so a narrow window moves all of it to the second line */}
          <div className="ml-auto flex items-center gap-2.5">
            <Select
              value={ownPhp ?? PHP_DEFAULT}
              disabled={busy}
              onValueChange={(value) => {
                const target = value === PHP_DEFAULT ? null : value;
                if (target !== ownPhp) void setSitePhp(site.name, target);
              }}
            >
              <SelectTrigger size="sm" aria-label={`PHP version of ${host}`} className="w-[124px] text-[13px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="min-w-56">
                <SelectItem
                  value={PHP_DEFAULT}
                  icon={<VersionPlate version={defaultPhp} />}
                  sub={`Now ${defaultPhp}, set in Settings`}
                >
                  Default PHP
                </SelectItem>
                <SelectSeparator />
                <PhpVersionItems versions={phpChoices} installed={discovery ? installedPhp : null} />
              </SelectContent>
            </Select>
            <label
              className="flex items-center gap-2 text-[13px] text-ink-2"
              title={site.secured ? "Turn off to use plain HTTP" : "Creates a certificate for this site"}
            >
              <Switch
                checked={site.secured}
                disabled={busy}
                aria-label={`HTTPS for ${host}`}
                onCheckedChange={(on) => void (on ? secureSite(site.name) : unsecureSite(site.name))}
              />
              HTTPS
            </label>
            <div className="flex items-center gap-1">
              <Button size="sm" variant="secondary" onClick={() => void openSiteUrl(site.name)}>
                <ExternalLink />
                Open
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="icon-sm" variant="ghost" aria-label={`More for ${host}`}>
                    <Ellipsis />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" menu={menu} />
              </DropdownMenu>
            </div>
          </div>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent menu={menu} />
    </ContextMenu>
  );
}
