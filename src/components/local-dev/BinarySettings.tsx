import { Loader2, Save, Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
    <div className="h-full overflow-auto p-4 md:p-6">
      <div className="mx-auto flex max-w-3xl flex-col gap-4">
        <div>
          <h2 className="text-sm font-semibold">Settings</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Ports, domain ending, and runtime of the local stack.
          </p>
        </div>

        <Card className="py-4">
          <CardHeader className="px-4 pb-2 pt-0">
            <CardTitle className="flex items-center gap-2 text-sm">
              <Settings2 className="h-4 w-4" />
              HTTP & DNS
            </CardTitle>
            <CardDescription className="text-xs">
              Saving applies everything at once: configs are regenerated and nginx
              restarts if it is running. Port 80 also needs the LaunchDaemon below.
            </CardDescription>
          </CardHeader>
          {!settingsLoaded ? (
            loadError ? (
              <ErrorState
                compact
                title="Couldn't load the settings"
                error={loadError}
                onRetry={() => void loadSettings()}
              />
            ) : (
              <LoadingState compact label="Loading settings..." />
            )
          ) : (
            <CardContent className="grid gap-3 px-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="http-port" className="text-xs">
                  HTTP port
                </Label>
                <Input
                  id="http-port"
                  value={portText}
                  disabled={settingsBusy}
                  onChange={(e) => setDraft("http_port", e.target.value)}
                  className="h-8 text-xs"
                  inputMode="numeric"
                  aria-invalid={port === null}
                />
                {port === null ? (
                  <p className="text-[10px] text-destructive">
                    Enter a whole number from 1 to 65535.
                  </p>
                ) : effectivePort != null ? (
                  <p
                    className={cn(
                      "text-[10px]",
                      effectivePort !== port
                        ? "text-amber-700 dark:text-amber-400"
                        : "text-muted-foreground",
                    )}
                  >
                    {effectivePort !== port
                      ? `nginx is set to :${effectivePort}. Save to apply :${port}.`
                      : `nginx is set to :${effectivePort}`}
                  </p>
                ) : null}
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Default PHP</Label>
                <Select
                  value={php}
                  disabled={settingsBusy}
                  onValueChange={(v) => setDraft("default_php_version", v)}
                >
                  <SelectTrigger className="h-8 w-full text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {phpChoices.map((v) => (
                      <SelectItem key={v} value={v} className="text-xs">
                        PHP {v}
                        {discovery && !installedPhp.includes(v) && " (not installed)"}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="tld" className="text-xs">
                  TLD
                </Label>
                <Input
                  id="tld"
                  value={tldText}
                  disabled={settingsBusy}
                  onChange={(e) => setDraft("tld", e.target.value)}
                  className="h-8 text-xs"
                  aria-invalid={tld === null}
                />
                {tld === null ? (
                  <p className="text-[10px] text-destructive">
                    Use letters, numbers, and hyphens only, such as test.
                  </p>
                ) : appliedTld !== undefined && tld !== appliedTld ? (
                  <p className="text-[10px] text-amber-700 dark:text-amber-400">
                    Sites now use *.{appliedTld}. After saving, run the DNS setup below again.
                  </p>
                ) : null}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="loopback" className="text-xs">
                  Loopback
                </Label>
                <Input
                  id="loopback"
                  value={loopback}
                  disabled={settingsBusy}
                  onChange={(e) => setDraft("loopback", e.target.value)}
                  className="h-8 font-mono text-xs"
                  aria-invalid={!loopback.trim()}
                />
                {!loopback.trim() && (
                  <p className="text-[10px] text-destructive">Enter an address, such as 127.0.0.1.</p>
                )}
              </div>
              <div className="sm:col-span-2">
                <Button
                  size="sm"
                  className="h-8 gap-1.5 text-xs"
                  disabled={settingsBusy || !valid}
                  onClick={() => void saveAll()}
                >
                  {settingsBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5" />
                  )}
                  {settingsBusy ? "Applying..." : "Save and apply"}
                </Button>
              </div>
            </CardContent>
          )}
        </Card>

        <Card className="py-4">
          <CardHeader className="px-4 pb-2 pt-0">
            <CardTitle className="text-sm">Read-only paths</CardTitle>
            <CardDescription className="text-xs">
              Badami local-dev runtime layout (Application Support).
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 px-4">
            {!paths ? (
              <p className="text-xs text-muted-foreground">Run discovery to load paths.</p>
            ) : (
              <dl className="space-y-1.5 font-mono text-[11px]">
                {(
                  [
                    ["Root", paths.local_dev_root],
                    ["Valet config", paths.config_valet],
                    ["Nginx", paths.nginx],
                    ["FPM", paths.fpm],
                    ["Socks", paths.socks],
                    ["MariaDB wrapper", paths.mariadb],
                    ["Valet server", paths.valet_server],
                    ["PIDs", paths.pids],
                    ["Logs", paths.logs],
                    ["Import snapshots", paths.import],
                    ["Runtime binaries", paths.runtime],
                    ["Service data", paths.data],
                    ["PHP ini", paths.php_config],
                  ] as const
                ).map(([label, value]) => (
                  <div key={label} className="grid grid-cols-[110px_1fr] gap-2">
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className="truncate" title={value}>
                      {value}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </CardContent>
        </Card>

        <BootstrapCard />
        <TlsCard />
        <RuntimeCard />
      </div>
    </div>
  );
}
