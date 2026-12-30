import { useEffect, useState } from "react";
import { CircleAlert, CircleCheck, Download, RefreshCw, Terminal, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ProgressBar } from "@/components/ui/progress";
import { Spinner } from "@/components/ui/spinner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ErrorState, LoadingState } from "@/components/ui/view-state";
import { LoadErrorNote } from "@/components/local-dev/LoadErrorNote";
import { Hint, Section } from "@/components/local-dev/Section";
import { shortPath } from "@/components/local-dev/serviceView";
import { runtimeKey, useLocalDevStore } from "@/stores/localDevStore";

/** Human label per role, kept short so the row fits at narrow widths. */
const ROLE_LABEL: Record<string, string> = {
  nginx: "nginx",
  php: "PHP",
  mariadb: "MariaDB",
  redis: "Redis",
  dnsmasq: "dnsmasq",
};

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
  const [removeTarget, setRemoveTarget] = useState<{ role: string; version: string } | null>(
    null,
  );

  useEffect(() => {
    void loadProvisionStatus();
    void loadUpdateSources();
    void loadDatadirPreflight();
    void loadShellIntegration();
  }, [loadProvisionStatus, loadUpdateSources, loadDatadirPreflight, loadShellIntegration]);

  const roles = provisionStatus?.roles ?? [];
  const ownedCount = roles.reduce((sum, r) => sum + r.installed.length, 0);
  const unverified = roles.flatMap((r) =>
    r.installed.filter((v) => !v.verified).map((v) => `${r.role} ${v.version}`),
  );
  const preflight = migrationPreflight;

  /** Sources not already installed, so the picker never offers a no-op. Null until loaded. */
  const installable =
    updateSources &&
    provisionStatus &&
    updateSources.filter(
      (source) =>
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
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Refresh"
            title="Refresh"
            disabled={provisionBusy}
            onClick={() => {
              void loadProvisionStatus();
              void loadUpdateSources();
              void loadDatadirPreflight();
              void loadShellIntegration();
            }}
          >
            <RefreshCw />
          </Button>
          <Button size="sm" disabled={provisionBusy} onClick={() => setAddOpen(true)}>
            <Download />
            Add version
          </Button>
        </>
      }
    >
      {provisionBusy && (
        <div className="space-y-2 rounded-2xl bg-well p-3.5" role="status">
          <p className="text-[13px] font-medium">Installing {installing ?? "the runtime"}</p>
          <ProgressBar label={`Installing ${installing ?? "the runtime"}`} />
          <p className="text-xs text-ink-2">
            Downloading, checking, and unpacking. You can keep working, Badami tells you when it is done.
          </p>
        </div>
      )}

      {errors.provision &&
        (provisionStatus ? (
          <LoadErrorNote
            title="Couldn't refresh the installed versions"
            error={errors.provision}
            onRetry={() => void loadProvisionStatus()}
          />
        ) : (
          <ErrorState
            compact
            title="Couldn't load the installed versions"
            error={errors.provision}
            onRetry={() => void loadProvisionStatus()}
          />
        ))}
      {!provisionStatus && !errors.provision && (
        <LoadingState compact label="Loading installed versions" />
      )}

      {provisionStatus && ownedCount === 0 && (
        <Hint>No binaries installed yet. Add a version to get the local stack running.</Hint>
      )}
      {unverified.length > 0 && (
        <Hint tone="warning">
          The files of {unverified.join(", ")} changed since they were installed. Remove and add them again.
        </Hint>
      )}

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
                    {role.missing_reason ?? "Not installed"}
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
                                onClick={() => void selectRuntimeVersion(role.role, version.version)}
                              >
                                Use
                              </Button>
                            )}
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              aria-label={`Remove ${role.role} ${version.version}`}
                              title="Remove"
                              disabled={roleBusy}
                              onClick={() =>
                                setRemoveTarget({ role: role.role, version: version.version })
                              }
                            >
                              <Trash2 />
                            </Button>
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
          <Hint tone="warning">
            Your PATH points to a folder that no longer exists. Remove it, then add it again once a
            version is installed.
          </Hint>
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
                <RefreshCw />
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
      </div>

      <div className="space-y-2.5 border-t border-border pt-4">
        <h3 className="text-sm font-semibold">Database files</h3>

        {migrationBusy && (
          <div className="space-y-1.5" role="status">
            <ProgressBar label="Moving the MariaDB data" />
            <p className="text-xs text-ink-2">Moving the MariaDB data and checking the files.</p>
          </div>
        )}

        {preflight ? (
          <>
            <Hint>
              <p className="truncate font-mono text-foreground" title={preflight.dest}>
                {shortPath(preflight.dest)}
              </p>
              <p className="mt-0.5">
                {bytes(preflight.source_bytes)}
                {preflight.source_running && ", in use by a running server"}
              </p>
            </Hint>
            {preflight.warnings.length > 0 && (
              <ul className="list-inside list-disc text-xs text-muted-foreground">
                {preflight.warnings.slice(0, 3).map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            )}
          </>
        ) : errors.preflight ? (
          <ErrorState
            compact
            title="Couldn't check where the database lives"
            error={errors.preflight}
            onRetry={() => void loadDatadirPreflight()}
          />
        ) : (
          <p className="text-[13px] text-muted-foreground">Checking where the database lives</p>
        )}

        {migrationResult && !migrationResult.ok && (
          <Hint tone="warning">
            <p className="font-semibold">Some files did not verify</p>
            <ul className="mt-1 list-inside list-disc font-mono break-all">
              {migrationResult.failed_files.slice(0, 5).map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          </Hint>
        )}
      </div>

      {provisionStatus?.notes && provisionStatus.notes.length > 0 && (
        <ul className="list-inside list-disc text-xs text-muted-foreground">
          {provisionStatus.notes.slice(0, 3).map((n, i) => (
            <li key={i}>{n}</li>
          ))}
        </ul>
      )}

      <AlertDialog open={addOpen} onOpenChange={setAddOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Add a version</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-3 text-sm">
                {installable === null ? (
                  errors.sources ? (
                    <ErrorState
                      compact
                      title="Couldn't load the available versions"
                      error={errors.sources}
                      onRetry={() => void loadUpdateSources()}
                    />
                  ) : (
                    <LoadingState compact label="Loading versions" />
                  )
                ) : installable.length === 0 ? (
                  <p>
                    {updateSources?.length
                      ? "Everything available is already installed."
                      : "No versions are available for this Mac right now."}
                  </p>
                ) : (
                  <ul className="-mr-2 max-h-80 overflow-y-auto pr-2">
                    {installable.map((source) => (
                      <li key={source.id} className="flex min-h-11 items-center gap-2">
                        <span className="font-medium text-foreground">
                          {ROLE_LABEL[source.role] ?? source.role}
                        </span>
                        <span className="font-mono text-[13px]">{source.version}</span>
                        {!source.sha256 && <Badge variant="warning">No checksum published</Badge>}
                        <Button
                          size="sm"
                          variant="secondary"
                          className="ml-auto"
                          disabled={provisionBusy}
                          onClick={() => {
                            setAddOpen(false);
                            void installRuntimeFromUpstream(source.id);
                          }}
                        >
                          Install
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="text-xs">
                  Badami checks each download that has a checksum before it unpacks it.
                </p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Close</AlertDialogCancel>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={removeTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRemoveTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Remove {removeTarget ? `${ROLE_LABEL[removeTarget.role] ?? removeTarget.role} ${removeTarget.version}` : ""}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              The files are deleted from this Mac. A service that runs now keeps running until you
              restart it.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                const target = removeTarget;
                setRemoveTarget(null);
                if (target) void uninstallRuntimeVersion(target.role, target.version);
              }}
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Section>
  );
}
