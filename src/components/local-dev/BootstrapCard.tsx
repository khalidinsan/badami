import { useEffect, useMemo, useState } from "react";
import { RotateCw, ShieldCheck, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { ProgressBar } from "@/components/ui/progress";
import { ErrorState, LoadingState } from "@/components/ui/view-state";
import { LoadErrorNote } from "@/components/local-dev/LoadErrorNote";
import { CodeBlock, Fact, Hint, Section } from "@/components/local-dev/Section";
import { confirmAction } from "@/lib/confirm";
import { useLocalDevStore } from "@/stores/localDevStore";
import type {
  BootstrapPackageId,
  BootstrapUninstallPackageId,
  LaunchdUnitInfo,
} from "@/types/localDev";

const PACKAGES: { id: BootstrapPackageId; label: string; description: string }[] = [
  {
    id: "dns_only",
    label: "DNS",
    description: "Makes site addresses resolve, through a small system helper. Start with this one.",
  },
  {
    id: "dns_high_port",
    label: "DNS without a helper",
    description: "DNS on a high port that needs no system helper.",
  },
  {
    id: "http_80",
    label: "Port 80",
    description: "A system helper that runs nginx on port 80, so addresses need no port number.",
  },
  {
    id: "full",
    label: "DNS and port 80",
    description: "Both helpers at once.",
  },
  {
    id: "resync",
    label: "Copy the configs again",
    description:
      "The port 80 helper reads its own copy of the configs. Copy them again after you change the PHP version or HTTPS of a site.",
  },
];

type UninstallKind = BootstrapUninstallPackageId;

const UNINSTALL_PACKAGES: { id: UninstallKind; label: string; description: string }[] = [
  {
    id: "dns_only",
    label: "DNS helper",
    description: "Stops and removes Badami's dnsmasq helper and its files.",
  },
  {
    id: "http_80",
    label: "Port 80 helper",
    description: "Stops and removes Badami's nginx helper. Sites move back to port 8080.",
  },
  {
    id: "full",
    label: "Both helpers",
    description: "Removes both. The resolver file stays.",
  },
  {
    id: "resolver",
    label: "Resolver file",
    description: "Removes the file in /etc/resolver. If Badami didn't write it, you are asked first.",
  },
];

export function BootstrapCard() {
  const bootstrapStatus = useLocalDevStore((s) => s.bootstrapStatus);
  const bootstrapResult = useLocalDevStore((s) => s.bootstrapResult);
  const bootstrapUninstallResult = useLocalDevStore((s) => s.bootstrapUninstallResult);
  const bootstrapBusy = useLocalDevStore((s) => s.bootstrapBusy);
  const settings = useLocalDevStore((s) => s.settings);
  const loadBootstrapStatus = useLocalDevStore((s) => s.loadBootstrapStatus);
  const bootstrapInstall = useLocalDevStore((s) => s.bootstrapInstall);
  const bootstrapUninstall = useLocalDevStore((s) => s.bootstrapUninstall);

  const [pkg, setPkg] = useState<BootstrapPackageId>("dns_only");
  const [uninstallOpen, setUninstallOpen] = useState<UninstallKind | null>(null);
  const settingsBusy = useLocalDevStore((s) => s.settingsBusy);
  const loadError = useLocalDevStore((s) => s.loadErrors.bootstrap);
  const busy = bootstrapBusy || settingsBusy;

  useEffect(() => {
    void loadBootstrapStatus(settings.tld || undefined);
  }, [loadBootstrapStatus, settings.tld]);

  useEffect(() => {
    if (bootstrapStatus?.recommended_package) {
      const rec = bootstrapStatus.recommended_package as BootstrapPackageId;
      if (PACKAGES.some((p) => p.id === rec)) setPkg(rec);
    }
  }, [bootstrapStatus?.recommended_package]);

  const status = bootstrapStatus;

  const uninstallMeta = useMemo(
    () => (uninstallOpen ? UNINSTALL_PACKAGES.find((p) => p.id === uninstallOpen) : null),
    [uninstallOpen],
  );

  const uninstall = async (kind: UninstallKind) => {
    const result = await bootstrapUninstall({ package: kind, dry_run: false });
    if (!result?.resolver_refused) return;
    const force = await confirmAction({
      title: "Remove a resolver file Badami didn't write?",
      description: `${status?.resolver_path ?? "The resolver file"} doesn't have the "# managed-by: badami" marker, so you or another tool created it. It was kept. Removing it stops the DNS setup it belongs to.`,
      confirmLabel: "Remove anyway",
      destructive: true,
    });
    if (force) await bootstrapUninstall({ package: kind, dry_run: false, confirm_resolver: true });
  };

  const refresh = () => void loadBootstrapStatus(settings.tld || undefined);

  return (
    <Section
      title="DNS and port 80 setup"
      description="macOS protects DNS and port 80. A small system helper lets Badami use them without asking for your password at every start."
      actions={
        <Button size="sm" variant="ghost" disabled={busy} onClick={refresh}>
          Refresh
        </Button>
      }
    >
      {loadError &&
        (status ? (
          <LoadErrorNote title="Couldn't refresh the setup status" error={loadError} onRetry={refresh} />
        ) : (
          <ErrorState
            compact
            title="Couldn't read the setup status"
            error={loadError}
            onRetry={refresh}
          />
        ))}
      {!status && !loadError && <LoadingState compact label="Checking the setup" />}
      {status && (
        <div className="grid gap-2 sm:grid-cols-2">
          <Fact
            ok={status.dns_bootstrap_complete ? true : null}
            title="DNS helper"
            detail={unitDetail(status.dnsmasq)}
          />
          <Fact
            ok={status.http_bootstrap_complete ? true : null}
            title="Port 80 helper"
            detail={unitDetail(status.nginx)}
          />
          <Fact
            className="sm:col-span-2"
            ok={status.resolver_present ? true : null}
            title="Resolver file"
            detail={`${status.resolver_path}${
              status.resolver_present
                ? status.resolver_port != null
                  ? `, port ${status.resolver_port}`
                  : ""
                : " is missing"
            }`}
          />
        </div>
      )}

      <div className="space-y-1.5">
        <Label htmlFor="setup-package">What to set up</Label>
        <Select value={pkg} disabled={busy} onValueChange={(v) => setPkg(v as BootstrapPackageId)}>
          <SelectTrigger id="setup-package" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PACKAGES.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.label}
                {status?.recommended_package === p.id && (
                  <span className="text-xs text-muted-foreground">Suggested</span>
                )}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">
          {PACKAGES.find((p) => p.id === pkg)?.description}
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button
          disabled={busy}
          loading={bootstrapBusy}
          onClick={() =>
            void bootstrapInstall({
              package: pkg,
              dry_run: false,
              attempt_privileged_install: true,
            })
          }
        >
          {pkg === "resync" ? <RotateCw /> : <ShieldCheck />}
          {bootstrapBusy ? "Working on it" : pkg === "resync" ? "Copy configs" : "Set up"}
        </Button>
        <Button
          variant="outline"
          disabled={busy}
          title="Writes the setup files so you can read them. Installs nothing."
          onClick={() =>
            void bootstrapInstall({
              package: pkg,
              dry_run: true,
              attempt_privileged_install: false,
            })
          }
        >
          Only write the files
        </Button>
      </div>
      {bootstrapBusy && (
        <div className="space-y-1.5" role="status">
          <ProgressBar label="Changing the setup" />
          <p className="text-xs text-ink-2">Enter your Mac password if macOS asks for it.</p>
        </div>
      )}
      {settingsBusy && !bootstrapBusy && (
        <p className="text-xs text-ink-2">Wait until the settings are applied.</p>
      )}
      {status && !status.http_bootstrap_complete && (
        <Hint>Until the port 80 helper is set up, macOS asks for your password each time nginx starts on port 80.</Hint>
      )}

      {bootstrapResult && (
        <div className="space-y-2 rounded-2xl bg-well p-3.5 text-xs">
          <p className="text-[13px] font-semibold">
            Last setup: {PACKAGES.find((p) => p.id === bootstrapResult.package)?.label ?? bootstrapResult.package}
            {bootstrapResult.dry_run ? ", files only" : ""}
          </p>
          {bootstrapResult.written.length > 0 && (
            <ul className="max-h-24 overflow-auto font-mono text-muted-foreground">
              {bootstrapResult.written.map((w) => (
                <li key={w} className="truncate" title={w}>
                  {w}
                </li>
              ))}
            </ul>
          )}
          {bootstrapResult.install_instructions.length > 0 && (
            <ol className="list-inside list-decimal space-y-0.5 text-ink-2">
              {bootstrapResult.install_instructions.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ol>
          )}
          {bootstrapResult.install_command && <CodeBlock>{bootstrapResult.install_command}</CodeBlock>}
        </div>
      )}

      {status?.notes && status.notes.length > 0 && (
        <ul className="list-inside list-disc text-xs text-muted-foreground">
          {status.notes.slice(0, 3).map((n, i) => (
            <li key={i}>{n}</li>
          ))}
        </ul>
      )}

      {/* ── Uninstall section ─────────────────────────────────────── */}
      <div className="border-t border-border pt-4">
        <h3 className="text-[13px] font-semibold">Remove the setup</h3>
        <p className="text-xs text-muted-foreground">Only removes what Badami installed.</p>
        <ul className="mt-1.5">
          {UNINSTALL_PACKAGES.map((item) => (
            <li key={item.id} className="flex items-center gap-3 py-1.5">
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-medium">{item.label}</p>
                <p className="text-xs text-muted-foreground">{item.description}</p>
              </div>
              <Button
                size="sm"
                variant="ghost"
                className="text-danger-ink"
                aria-label={`Remove ${item.label}`}
                disabled={busy}
                onClick={() => setUninstallOpen(item.id)}
              >
                <Trash2 />
                Remove
              </Button>
            </li>
          ))}
        </ul>
        {bootstrapUninstallResult && (
          <div className="mt-2 space-y-2 rounded-2xl bg-well p-3.5 text-xs">
            <p className="text-[13px] font-semibold">
              Last removal:{" "}
              {UNINSTALL_PACKAGES.find((p) => p.id === bootstrapUninstallResult.package)?.label ??
                bootstrapUninstallResult.package}
              {bootstrapUninstallResult.dry_run
                ? ", only planned"
                : bootstrapUninstallResult.executed
                  ? ", done"
                  : ", nothing removed"}
            </p>
            {bootstrapUninstallResult.labels.length > 0 && (
              <p className="break-words text-ink-2">{bootstrapUninstallResult.labels.join(", ")}</p>
            )}
            {bootstrapUninstallResult.steps.length > 0 && (
              <CodeBlock>{bootstrapUninstallResult.steps.join("\n")}</CodeBlock>
            )}
          </div>
        )}
      </div>

      <AlertDialog
        open={uninstallOpen !== null}
        onOpenChange={(open) => {
          if (!open) setUninstallOpen(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove: {uninstallMeta?.label}?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm">
                <p>{uninstallMeta?.description}</p>
                {uninstallOpen === "resolver" && (
                  <p>
                    The file is <code className="font-mono">/etc/resolver/{settings.tld || "test"}</code>.
                  </p>
                )}
                {(uninstallOpen === "http_80" || uninstallOpen === "full") && (
                  <p>If nginx is on port 80, Badami then moves your sites to port 8080.</p>
                )}
                <p>macOS asks for your administrator password once.</p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={busy}
              onClick={() => {
                if (!uninstallOpen) return;
                setUninstallOpen(null);
                void uninstall(uninstallOpen);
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

function unitDetail(unit: LaunchdUnitInfo): string {
  if (unit.loaded) return "Installed and active";
  if (unit.system_plist_present) return "Installed, but not active";
  return unit.scaffold_present ? "Files written, not installed" : "Not installed";
}
