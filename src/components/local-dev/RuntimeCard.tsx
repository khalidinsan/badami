import { useEffect, useState } from "react";
import {
  CircleAlert,
  CircleCheck,
  CodeXml,
  Database,
  Download,
  Globe,
  Network,
  Terminal,
  Trash2,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { AppTile } from "@/components/ui/app-tile";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFoot,
  DialogHead,
} from "@/components/ui/dialog";
import { Collapse, RefreshIcon } from "@/components/ui/motion";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import { Plate } from "@/components/ui/plate";
import { ProgressBar } from "@/components/ui/progress";
import { Spinner } from "@/components/ui/spinner";
import { Tip } from "@/components/ui/tooltip";
import { EmptyState } from "@/components/ui/view-state";
import { LoadErrorNote, LoadingLine } from "@/components/local-dev/LoadErrorNote";
import { Section } from "@/components/local-dev/Section";
import { shortPath } from "@/components/local-dev/serviceView";
import { confirmAction } from "@/lib/confirm";
import { runtimeKey, useLocalDevStore } from "@/stores/localDevStore";

/** Human label per role, kept short so the row fits at narrow widths. */
const ROLE_LABEL: Record<string, string> = {
  nginx: "nginx",
  php: "PHP",
  mariadb: "MariaDB",
  redis: "Redis",
  dnsmasq: "dnsmasq",
};

const ROLE_ICON: Record<string, LucideIcon> = {
  nginx: Globe,
  php: CodeXml,
  mariadb: Database,
  redis: Zap,
  dnsmasq: Network,
};

/** Installing and moving look the same */
function WorkBlock({ title, children }: { title: string; children: string }) {
  return (
    <div className="space-y-2 rounded-2xl bg-well p-3.5" role="status">
      <p className="flex items-center gap-2 text-[13px] font-medium">
        <Spinner className="size-4 text-primary" />
        {title}
      </p>
      <ProgressBar label={title} />
      <p className="text-xs text-ink-2">{children}</p>
    </div>
  );
}

function bytes(size: number): string {
  if (!Number.isFinite(size) || size <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = size;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`;
}

/**
 * Runtime panel inside Settings: the binaries and database files this machine
 * runs, and the controls to add, switch, or remove a version.
 */
export function RuntimeCard() {
  const provisionStatus = useLocalDevStore((s) => s.provisionStatus);
  const provisionBusy = useLocalDevStore((s) => s.provisionBusy);
  const installing = useLocalDevStore((s) => s.installing);
  const migrationBusy = useLocalDevStore((s) => s.migrationBusy);
  const updateSources = useLocalDevStore((s) => s.updateSources);
  const migrationPreflight = useLocalDevStore((s) => s.migrationPreflight);
  const migrationResult = useLocalDevStore((s) => s.migrationResult);
  const loadProvisionStatus = useLocalDevStore((s) => s.loadProvisionStatus);
  const loadUpdateSources = useLocalDevStore((s) => s.loadUpdateSources);
  const loadDatadirPreflight = useLocalDevStore((s) => s.loadDatadirPreflight);
  const selectRuntimeVersion = useLocalDevStore((s) => s.selectRuntimeVersion);
  const uninstallRuntimeVersion = useLocalDevStore((s) => s.uninstallRuntimeVersion);
  const installRuntimeFromUpstream = useLocalDevStore((s) => s.installRuntimeFromUpstream);
  const shellIntegration = useLocalDevStore((s) => s.shellIntegration);
  const shellBusy = useLocalDevStore((s) => s.shellIntegrationBusy);
  const loadShellIntegration = useLocalDevStore((s) => s.loadShellIntegration);
  const installShellIntegration = useLocalDevStore((s) => s.installShellIntegration);
  const uninstallShellIntegration = useLocalDevStore((s) => s.uninstallShellIntegration);
  const runtimeBusy = useLocalDevStore((s) => s.runtimeBusy);
  const errors = useLocalDevStore((s) => s.loadErrors);

  const [addOpen, setAddOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const shellNote = useLocalDevStore((s) => s.shellNote);

  const refresh = async () => {
    setRefreshing(true);
    await Promise.all([loadProvisionStatus(), loadUpdateSources(), loadDatadirPreflight(), loadShellIntegration()]);
    setRefreshing(false);
  };

  const remove = async (role: string, version: string) => {
    const name = `${ROLE_LABEL[role] ?? role} ${version}`;
    const confirmed = await confirmAction({
      title: `Remove ${name}?`,
      description: "Its files are deleted from this Mac. A service that runs now goes on until you restart it.",
      icon: Trash2,
      confirmLabel: `Remove ${name}`,
      cancelLabel: "Keep it",
      destructive: true,
    });
    if (confirmed) void uninstallRuntimeVersion(role, version);
  };

  /** MariaDB changes its data for a new series, such as 10.11 to 11.8, and there is no way back. */
  const use = async (role: string, version: string) => {
    const series = (v: string) => v.split(".").slice(0, 2).join(".");
    const current = roles.find((r) => r.role === role)?.installed.find((v) => v.selected)?.version;
    if (role === "mariadb" && current && series(current) !== series(version)) {
      const confirmed = await confirmAction({
        title: `Switch MariaDB to ${version}?`,
        description: `Your databases may not open in ${current} again once ${version} has used them. Export the ones you need first.`,
        icon: Database,
        tone: "amber",
        confirmLabel: `Switch to ${version}`,
        cancelLabel: `Stay on ${current}`,
        destructive: true,
      });
      if (!confirmed) return;
    }
    void selectRuntimeVersion(role, version);
  };

  useEffect(() => {
    void loadProvisionStatus();
    void loadUpdateSources();
    void loadDatadirPreflight();
    void loadShellIntegration();
  }, [loadProvisionStatus, loadUpdateSources, loadDatadirPreflight, loadShellIntegration]);

  const roles = provisionStatus?.roles ?? [];
  const ownedCount = roles.reduce((sum, r) => sum + r.installed.length, 0);
  const unverified = roles.flatMap((r) =>
    r.installed.filter((v) => !v.verified).map((v) => `${ROLE_LABEL[r.role] ?? r.role} ${v.version}`),
  );
  const preflight = migrationPreflight;

  /** What can be installed and is not yet. Null until loaded. */
  const installable =
    updateSources &&
    provisionStatus &&
    updateSources.filter(
      (source) =>
        source.url &&
        !roles.some(
          (r) => r.role === source.role && r.installed.some((v) => v.version === source.version),
        ),
    );

  return (
    <Section
      title="Versions"
      description="The programs and database files Local Dev runs. Add a version, switch the one in use, or remove one."
      actions={
        <>
          <Tip label="Refresh">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Refresh"
              disabled={provisionBusy || refreshing}
              onClick={() => void refresh()}
            >
              <RefreshIcon busy={refreshing} />
            </Button>
          </Tip>
          <Button size="sm" disabled={provisionBusy} onClick={() => setAddOpen(true)}>
            <Download />
            Add version
          </Button>
        </>
      }
    >
      <Collapse open={provisionBusy}>
        <WorkBlock title={`Installing ${installing ?? "the runtime"}`}>
          Downloading, checking, and unpacking. You can keep working, Badami tells you when it is done.
        </WorkBlock>
      </Collapse>

      {errors.provision && (
        <LoadErrorNote
          stale={!!provisionStatus}
          title={provisionStatus ? "Couldn't refresh the installed versions" : "Couldn't load the installed versions"}
          error={errors.provision}
          onRetry={() => void loadProvisionStatus()}
        />
      )}
      {!provisionStatus && !errors.provision && <LoadingLine>Loading installed versions</LoadingLine>}

      {provisionStatus && ownedCount === 0 && (
        <Notice tone="blue" title="Nothing is installed yet">
          Add nginx and PHP to run your sites.
        </Notice>
      )}
      <NoticeSlot>
        {unverified.length > 0 && (
          <Notice tone="warning" title={`The files of ${unverified.join(", ")} changed since they were installed`}>
            Remove and add them again.
          </Notice>
        )}
      </NoticeSlot>

      {roles.length > 0 && (
        <ul>
          {roles.map((role) => {
            const roleBusy =
              provisionBusy ||
              role.installed.some((v) => runtimeBusy[runtimeKey(role.role, v.version)]);
            return (
              <li
                key={role.role}
                className="flex flex-col gap-1 border-t border-border py-2.5 first:border-0 first:pt-0 sm:flex-row sm:gap-4"
              >
                <span className="w-24 shrink-0 text-sm leading-8 font-medium">
                  {ROLE_LABEL[role.role] ?? role.role}
                </span>
                {role.installed.length === 0 ? (
                  <span className="text-[13px] leading-8 text-muted-foreground">
                    Not installed
                  </span>
                ) : (
                  <ul className="min-w-0 flex-1">
                    {role.installed.map((version) => {
                      const busy = runtimeBusy[runtimeKey(role.role, version.version)];
                      return (
                        <li key={version.version} className="flex min-h-8 items-center gap-2 text-[13px]">
                          {version.verified ? (
                            <CircleCheck className="size-4 shrink-0 text-success-ink" aria-label="Checked" />
                          ) : (
                            <CircleAlert className="size-4 shrink-0 text-danger-ink" aria-label="Changed" />
                          )}
                          <span className="font-mono">{version.version}</span>
                          {version.selected && <Badge>In use</Badge>}
                          {!version.verified && (
                            <span className="text-xs text-danger-ink">File changed, add it again</span>
                          )}
                          <div className="ml-auto flex items-center gap-1">
                            {busy && (
                              <span className="flex items-center gap-1.5 text-xs text-ink-2">
                                <Spinner className="size-3 text-primary" />
                                Updating
                              </span>
                            )}
                            {!version.selected && version.verified && (
                              <Button
                                size="xs"
                                variant="secondary"
                                disabled={roleBusy}
                                onClick={() => void use(role.role, version.version)}
                              >
                                Use
                              </Button>
                            )}
                            <Tip label="Remove">
                              <Button
                                size="icon-sm"
                                variant="ghost"
                                aria-label={`Remove ${role.role} ${version.version}`}
                                disabled={roleBusy}
                                onClick={() => void remove(role.role, version.version)}
                              >
                                <Trash2 />
                              </Button>
                            </Tip>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <div className="space-y-2.5 border-t border-border pt-4">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-semibold">In the terminal</h3>
          {shellIntegration?.installed && <Badge variant="success">On PATH</Badge>}
        </div>

        {errors.shell && (
          <LoadErrorNote
            title="Couldn't check your PATH"
            error={errors.shell}
            onRetry={() => void loadShellIntegration()}
          />
        )}

        <p className="text-[13px] text-ink-2">
          {shellIntegration?.installed
            ? "These commands work in any terminal. Open a new one to use them."
            : "Put these versions on your PATH, so php, mysql, and redis-cli work in any terminal."}
        </p>

        {shellIntegration?.installed && shellIntegration.commands.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {shellIntegration.commands.map((c) => (
              <code key={c} className="rounded-md bg-track px-1.5 py-0.5 font-mono text-xs">
                {c}
              </code>
            ))}
          </div>
        )}

        {shellIntegration?.stale && (
          <Notice tone="warning" title="Your PATH points to a folder that is gone">
            Remove it, then add it again once a version is installed.
          </Notice>
        )}

        {shellIntegration && (
          <p className="truncate font-mono text-xs text-muted-foreground" title={shellIntegration.profile}>
            {shortPath(shellIntegration.profile)}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {shellIntegration?.installed ? (
            <>
              <Button
                size="sm"
                variant="outline"
                loading={shellBusy}
                onClick={() => void installShellIntegration()}
              >
                <RefreshIcon busy={shellBusy} />
                {shellBusy ? "Updating" : "Update commands"}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={shellBusy}
                onClick={() => void uninstallShellIntegration()}
              >
                <Trash2 />
                Remove from PATH
              </Button>
            </>
          ) : (
            <>
              <Button
                size="sm"
                variant="outline"
                disabled={ownedCount === 0}
                loading={shellBusy}
                onClick={() => void installShellIntegration()}
              >
                <Terminal />
                {shellBusy ? "Adding to PATH" : "Add to PATH"}
              </Button>
              {provisionStatus && ownedCount === 0 && (
                <span className="text-xs text-muted-foreground">Add a version first.</span>
              )}
            </>
          )}
        </div>
        <NoticeSlot>
          {shellNote && (
            <Notice tone={shellNote.ok ? "success" : "danger"} title={shellNote.title}>
              {shellNote.detail}
            </Notice>
          )}
        </NoticeSlot>
      </div>

      <div className="space-y-2.5 border-t border-border pt-4">
        <h3 className="text-sm font-semibold">Database files</h3>

        <Collapse open={migrationBusy}>
          <WorkBlock title="Moving the MariaDB data">Copying the files and checking each one.</WorkBlock>
        </Collapse>

        {preflight ? (
          <>
            <div className="rounded-xl bg-well px-3.5 py-2.5 text-xs text-ink-2">
              <p className="truncate font-mono text-foreground" title={preflight.dest}>
                {shortPath(preflight.dest)}
              </p>
              <p className="mt-0.5">
                {bytes(preflight.source_bytes)}
                {preflight.source_running && ", in use by a running server"}
              </p>
            </div>
            {preflight.warnings.length > 0 && (
              <ul className="list-inside list-disc text-xs text-muted-foreground">
                {preflight.warnings.slice(0, 3).map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            )}
          </>
        ) : errors.preflight ? (
          <LoadErrorNote
            title="Couldn't check where the database lives"
            error={errors.preflight}
            onRetry={() => void loadDatadirPreflight()}
          />
        ) : (
          <LoadingLine>Checking where the database lives</LoadingLine>
        )}

        {migrationResult && !migrationResult.ok && (
          <Notice
            tone="warning"
            title="Some files did not verify"
            raw={migrationResult.failed_files.slice(0, 5).join("\n")}
          />
        )}
      </div>

      {provisionStatus?.notes && provisionStatus.notes.length > 0 && (
        <ul className="list-inside list-disc text-xs text-muted-foreground">
          {provisionStatus.notes.slice(0, 3).map((n, i) => (
            <li key={i}>{n}</li>
          ))}
        </ul>
      )}

      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent size="md">
          <DialogHead
            lead={<AppTile name="localdev" className="size-10" />}
            title="Add a version"
            description="Pick one to install. You can keep working meanwhile."
          />
          <DialogBody>
            {installable === null ? (
              errors.sources ? (
                <LoadErrorNote
                  title="Couldn't load the available versions"
                  error={errors.sources}
                  onRetry={() => void loadUpdateSources()}
                />
              ) : (
                <LoadingLine>Loading versions</LoadingLine>
              )
            ) : installable.length === 0 ? (
              <EmptyState
                compact
                icon={CircleCheck}
                title={updateSources?.some((s) => s.url) ? "Everything available is installed" : "No versions for this Mac right now"}
              />
            ) : (
              <>
                <ul>
                  {installable.map((source) => (
                    <li key={source.id} className="flex min-h-12 items-center gap-3">
                      <Plate icon={ROLE_ICON[source.role] ?? Download} />
                      <div className="min-w-0 flex-1">
                        <p className="flex items-baseline gap-2 text-[13px]">
                          <span className="font-semibold">{ROLE_LABEL[source.role] ?? source.role}</span>
                          <span className="truncate font-mono text-ink-2">{source.version}</span>
                        </p>
                        {!source.sha256 && <p className="text-xs text-warning-ink">No checksum published</p>}
                      </div>
                      <Button
                        size="sm"
                        variant="secondary"
                        aria-label={`Install ${ROLE_LABEL[source.role] ?? source.role} ${source.version}`}
                        disabled={provisionBusy}
                        onClick={() => {
                          setAddOpen(false);
                          void installRuntimeFromUpstream(source.id);
                        }}
                      >
                        <Download />
                        Install
                      </Button>
                    </li>
                  ))}
                </ul>
                <p className="mt-3 text-xs text-muted-foreground">
                  Badami checks each download that has a checksum before it unpacks it.
                </p>
              </>
            )}
          </DialogBody>
          <DialogFoot>
            <DialogClose asChild>
              <Button variant="secondary">Close</Button>
            </DialogClose>
          </DialogFoot>
        </DialogContent>
      </Dialog>
    </Section>
  );
}
