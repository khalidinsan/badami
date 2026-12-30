import { Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ErrorState, LoadingState } from "@/components/ui/view-state";
import { useLocalDevStore, type SettingsDraftKey } from "@/stores/localDevStore";
import { DEFAULT_LOCAL_DEV_SETTINGS } from "@/types/localDev";
import { BootstrapCard } from "@/components/local-dev/BootstrapCard";
import { TlsCard } from "@/components/local-dev/TlsCard";
import { RuntimeCard } from "@/components/local-dev/RuntimeCard";
import { Section } from "@/components/local-dev/Section";
import { parsePort, parseTld } from "@/lib/localDevUtils";
import { cn } from "@/lib/utils";

export function BinarySettings() {
  const settings = useLocalDevStore((s) => s.settings);
  const settingsBusy = useLocalDevStore((s) => s.settingsBusy);
  const discovery = useLocalDevStore((s) => s.discovery);
  const loadSettings = useLocalDevStore((s) => s.loadSettings);
  const applySettings = useLocalDevStore((s) => s.applySettings);
  const bootstrapStatus = useLocalDevStore((s) => s.bootstrapStatus);

  const draft = useLocalDevStore((s) => s.settingsDraft);
  const setDraft = useLocalDevStore((s) => s.setSettingsDraft);
  const loadError = useLocalDevStore((s) => s.loadErrors.settings);
  const appliedTld = useLocalDevStore((s) => s.sitesResult?.tld);

  // The migrations seed every setting, so an empty record means "not loaded".
  // Showing defaults instead would let Save overwrite the real values.
  const settingsLoaded = Object.keys(settings).length > 0;
  const value = (key: SettingsDraftKey) =>
    draft[key] ?? settings[key] ?? DEFAULT_LOCAL_DEV_SETTINGS[key];

  const portText = value("http_port");
  const php = value("default_php_version");
  const tldText = value("tld");
  const loopback = value("loopback");
  const port = parsePort(portText);
  const tld = parseTld(tldText);
  const valid = port !== null && tld !== null && loopback.trim() !== "";

  const installedPhp = (discovery?.badami?.php_versions ?? [])
    .filter((v) => v.available)
    .map((v) => v.version);
  const phpChoices = Array.from(new Set([...installedPhp, php]));

  const paths = discovery?.runtime_paths;

  /** Port nginx is really listening on, read from the generated conf. */
  const effectivePort = bootstrapStatus?.nginx_listen_port ?? null;

  const saveAll = async () => {
    if (port === null || tld === null) return;
    await applySettings({ port, php, tld, loopback: loopback.trim() });
  };

  return (
    // `relative` keeps the hidden form fields of Radix inside, or the whole page scrolls too.
    <div className="relative h-full overflow-y-auto px-6 pt-1 pb-24">
      <div className="mx-auto flex max-w-3xl flex-col gap-4">
        <RuntimeCard />

        <Section
          title="Web address and PHP"
          description="Saving writes the configs again and restarts nginx if it is running. Port 80 also needs the setup below."
        >
          {!settingsLoaded ? (
            loadError ? (
              <ErrorState
                compact
                title="Couldn't load the settings"
                error={loadError}
                onRetry={() => void loadSettings()}
              />
            ) : (
              <LoadingState compact label="Loading settings" />
            )
          ) : (
            <form
              className="grid gap-4 sm:grid-cols-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (valid && !settingsBusy) void saveAll();
              }}
            >
              <div className="space-y-1.5">
                <Label htmlFor="http-port">HTTP port</Label>
                <Input
                  id="http-port"
                  value={portText}
                  disabled={settingsBusy}
                  onChange={(e) => setDraft("http_port", e.target.value)}
                  inputMode="numeric"
                  aria-invalid={port === null}
                />
                {port === null ? (
                  <p className="text-xs text-danger-ink">Enter a whole number from 1 to 65535.</p>
                ) : effectivePort != null ? (
                  <p
                    className={cn(
                      "text-xs",
                      effectivePort !== port ? "text-warning-ink" : "text-muted-foreground",
                    )}
                  >
                    {effectivePort !== port
                      ? `nginx uses port ${effectivePort}. Save to change it to ${port}.`
                      : `nginx uses port ${effectivePort}.`}
                  </p>
                ) : null}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="default-php">Default PHP</Label>
                <Select
                  value={php}
                  disabled={settingsBusy}
                  onValueChange={(v) => setDraft("default_php_version", v)}
                >
                  <SelectTrigger id="default-php" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {phpChoices.map((v) => (
                      <SelectItem key={v} value={v}>
                        PHP {v}
                        {discovery && !installedPhp.includes(v) && " (not installed)"}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="tld">Address ending</Label>
                <Input
                  id="tld"
                  value={tldText}
                  disabled={settingsBusy}
                  onChange={(e) => setDraft("tld", e.target.value)}
                  aria-invalid={tld === null}
                />
                {tld === null ? (
                  <p className="text-xs text-danger-ink">
                    Use letters, numbers, and hyphens only, such as test.
                  </p>
                ) : appliedTld !== undefined && tld !== appliedTld ? (
                  <p className="text-xs text-warning-ink">
                    Sites now end in .{appliedTld}. After saving, run the DNS setup below again.
                  </p>
                ) : null}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="loopback">Local IP address</Label>
                <Input
                  id="loopback"
                  value={loopback}
                  disabled={settingsBusy}
                  onChange={(e) => setDraft("loopback", e.target.value)}
                  className="font-mono"
                  aria-invalid={!loopback.trim()}
                />
                {!loopback.trim() && (
                  <p className="text-xs text-danger-ink">Enter an address, such as 127.0.0.1.</p>
                )}
              </div>
              <div className="sm:col-span-2">
                <Button type="submit" disabled={!valid} loading={settingsBusy}>
                  <Save />
                  {settingsBusy ? "Applying" : "Save and apply"}
                </Button>
              </div>
            </form>
          )}
        </Section>

        <BootstrapCard />
        <TlsCard />

        <Section title="Folders" description="Where Local Dev keeps its files.">
          {!paths ? (
            <p className="text-[13px] text-muted-foreground">Looking for the folders</p>
          ) : (
            <dl className="space-y-1.5 text-xs">
              {(
                [
                  ["Everything", paths.local_dev_root],
                  ["Sites config", paths.config_valet],
                  ["nginx", paths.nginx],
                  ["PHP-FPM", paths.fpm],
                  ["Sockets", paths.socks],
                  ["MariaDB config", paths.mariadb],
                  ["Site server", paths.valet_server],
                  ["Process files", paths.pids],
                  ["Logs", paths.logs],
                  ["Import copies", paths.import],
                  ["Programs", paths.runtime],
                  ["Databases", paths.data],
                  ["PHP settings", paths.php_config],
                ] as const
              ).map(([label, value]) => (
                <div key={label} className="grid grid-cols-[120px_1fr] gap-2">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="truncate font-mono select-text" title={value}>
                    {value}
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </Section>
      </div>
    </div>
  );
}
