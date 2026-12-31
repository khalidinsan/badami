import { useEffect, useState } from "react";
import { FileText, Layers, Network, Plug, RotateCw, ShieldCheck, Trash2, TriangleAlert, type LucideIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Field } from "@/components/ui/field";
import { Collapse, RefreshIcon } from "@/components/ui/motion";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ProgressBar } from "@/components/ui/progress";
import { Tip } from "@/components/ui/tooltip";
import { LoadErrorNote, LoadingLine } from "@/components/local-dev/LoadErrorNote";
import { CodeBlock, Fact, Section } from "@/components/local-dev/Section";
import { confirmAction } from "@/lib/confirm";
import { useLocalDevStore } from "@/stores/localDevStore";
import type {
  BootstrapPackageId,
  BootstrapUninstallPackageId,
  LaunchdUnitInfo,
} from "@/types/localDev";

const PACKAGES: { id: BootstrapPackageId; label: string; icon: LucideIcon; sub: string; description: string }[] = [
  {
    id: "dns_high_port",
    label: "DNS",
    icon: Network,
    sub: "Site addresses work",
    description:
      "Tells macOS to ask Badami for site addresses, and starts Badami's DNS. Start with this one.",
  },
  {
    id: "dns_only",
    label: "DNS with a helper",
    icon: Network,
    sub: "Runs from the start of your Mac",
    description:
      "The same, but a small system helper answers. Site addresses then work before Badami is open.",
  },
  {
    id: "http_80",
    label: "Port 80",
    icon: Plug,
    sub: "Addresses need no port number",
    description: "A system helper that runs nginx on port 80, so addresses need no port number.",
  },
  {
    id: "full",
    label: "DNS and port 80",
    icon: Layers,
    sub: "Both helpers at once",
    description: "The DNS helper and the port 80 helper at once.",
  },
  {
    id: "resync",
    label: "Copy the configs again",
    icon: RotateCw,
    sub: "After you change a site",
    description:
      "The helpers run their own copy of the programs and configs. Copy them again after you change a site or install a new nginx.",
  },
];

type UninstallKind = BootstrapUninstallPackageId;

/** `question` and `verb` go in "Remove the port 80 helper?" and its red button. */
const UNINSTALL_PACKAGES: {
  id: UninstallKind;
  label: string;
  question: string;
  verb: string;
  description: string;
}[] = [
  {
    id: "dns_only",
    label: "DNS helper",
    question: "the DNS helper",
    verb: "Remove helper",
    description: "Stops and removes Badami's dnsmasq helper and its files.",
  },
  {
    id: "http_80",
    label: "Port 80 helper",
    question: "the port 80 helper",
    verb: "Remove helper",
    description: "Stops and removes Badami's nginx helper. Sites move back to port 8080.",
  },
  {
    id: "full",
    label: "Both helpers",
    question: "both helpers",
    verb: "Remove helpers",
    description: "Removes both. The resolver file stays.",
  },
  {
    id: "resolver",
    label: "Resolver file",
    question: "the resolver file",
    verb: "Remove file",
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

  const [pkg, setPkg] = useState<BootstrapPackageId>("dns_high_port");
  const [refreshing, setRefreshing] = useState(false);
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

  const uninstall = async (item: (typeof UNINSTALL_PACKAGES)[number]) => {
    const kind = item.id;
    const confirmed = await confirmAction({
      title: `Remove ${item.question}?`,
      description: [
        kind === "resolver"
          ? `It deletes /etc/resolver/${settings.tld || "test"}, so site addresses stop resolving.`
          : item.description,
        (kind === "http_80" || kind === "full") && "If nginx is on port 80, your sites move to port 8080.",
        "macOS asks for your password once.",
      ]
        .filter(Boolean)
        .join(" "),
      icon: Trash2,
      confirmLabel: item.verb,
      cancelLabel: "Keep it",
      destructive: true,
    });
    if (!confirmed) return;
    const result = await bootstrapUninstall({ package: kind, dry_run: false });
    if (!result?.resolver_refused) return;
    const force = await confirmAction({
      title: "Remove a file Badami didn't write?",
      description: `You or another tool made ${status?.resolver_path ?? "the resolver file"}. It was kept. Removing it stops the DNS setup it belongs to.`,
      icon: TriangleAlert,
      tone: "amber",
      cancelLabel: "Keep it",
      confirmLabel: "Remove anyway",
      destructive: true,
    });
    if (force) await bootstrapUninstall({ package: kind, dry_run: false, confirm_resolver: true });
  };

  const refresh = async () => {
    setRefreshing(true);
    await loadBootstrapStatus(settings.tld || undefined);
    setRefreshing(false);
  };

  return (
    <Section
      title="DNS and port 80 setup"
      description="macOS protects DNS and port 80. A small system helper lets Badami use them without asking for your password at every start."
      actions={
        <Tip label="Refresh">
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Refresh the setup status"
            disabled={busy || refreshing}
            onClick={() => void refresh()}
          >
            <RefreshIcon busy={refreshing} />
          </Button>
        </Tip>
      }
    >
      {loadError && (
        <LoadErrorNote
          stale={!!status}
          title={status ? "Couldn't refresh the setup status" : "Couldn't read the setup status"}
          error={loadError}
          onRetry={() => void refresh()}
        />
      )}
      {!status && !loadError && <LoadingLine>Checking the setup</LoadingLine>}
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

      <Field label="What to set up" hint={PACKAGES.find((p) => p.id === pkg)?.description}>
        {(c) => (
          <Select value={pkg} disabled={busy} onValueChange={(v) => setPkg(v as BootstrapPackageId)}>
            <SelectTrigger id={c.id} aria-describedby={c["aria-describedby"]} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PACKAGES.map((p) => (
                <SelectItem
                  key={p.id}
                  value={p.id}
                  icon={p.icon}
                  sub={p.sub}
                  aside={status?.recommended_package === p.id && <Badge variant="warning">Suggested</Badge>}
                >
                  {p.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </Field>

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
        <Tip label="Writes the setup files so you can read them. Installs nothing.">
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() =>
              void bootstrapInstall({
                package: pkg,
                dry_run: true,
                attempt_privileged_install: false,
              })
            }
          >
            <FileText />
            Only write the files
          </Button>
        </Tip>
      </div>
      <Collapse open={bootstrapBusy}>
        <div className="space-y-1.5" role="status">
          <ProgressBar label="Changing the setup" />
          <p className="text-xs text-ink-2">Enter your Mac password if macOS asks for it.</p>
        </div>
      </Collapse>
      {settingsBusy && !bootstrapBusy && (
        <p className="text-xs text-ink-2">Wait until the settings are applied.</p>
      )}
      <NoticeSlot>
        {status && !status.http_bootstrap_complete && (
          <Notice tone="blue" title="macOS asks for your password each time nginx starts on port 80">
            Until the port 80 helper is set up.
          </Notice>
        )}
      </NoticeSlot>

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
          {bootstrapResult.install_command && (
            <>
              <CopyButton text={bootstrapResult.install_command} label="Copy command">
                Copy command
              </CopyButton>
              <CodeBlock>{bootstrapResult.install_command}</CodeBlock>
            </>
          )}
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
                variant="destructive"
                aria-label={`Remove ${item.question}`}
                disabled={busy}
                onClick={() => void uninstall(item)}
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

    </Section>
  );
}

function unitDetail(unit: LaunchdUnitInfo): string {
  if (unit.loaded) return "Installed and active";
  if (unit.system_plist_present) return "Installed, but not active";
  return unit.scaffold_present ? "Files written, not installed" : "Not installed";
}
