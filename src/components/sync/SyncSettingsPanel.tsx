import { useState } from "react";
import {
  RefreshCw,
  Check,
  AlertCircle,
  Eye,
  EyeOff,
  Loader2,
  Wifi,
  Info,
  Rocket,
  Settings2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Separator } from "@/components/ui/separator";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { openSettings } from "@/components/settings/openSettings";
import { confirmAction } from "@/lib/confirm";
import { errorText, toastError } from "@/lib/errors";
import { useCredentialStore } from "@/stores/credentialStore";
import { useSettingsStore } from "@/stores/settingsStore";
import {
  describeSyncError,
  disableSync,
  enableSync,
  setSyncInterval,
  syncNow,
  useSyncStore,
} from "@/stores/syncStore";
import { toast } from "sonner";
import { useSyncLook } from "./syncStatus";
import { TursoDatabaseCreator } from "./TursoDatabaseCreator";
import { invoke } from "@tauri-apps/api/core";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import { HardDrive } from "lucide-react";
import { isMacOS } from "@/lib/platform";

dayjs.extend(relativeTime);

type SetupTab = "quick" | "manual";

/** Older versions kept the sync setup in the settings table. */
function useForgottenSetup() {
  const settings = useSettingsStore((s) => s.settings);
  const enabled = useSyncStore((s) => s.enabled);
  return !enabled && settings.sync_enabled === "true" ? (settings.sync_turso_url ?? "") : "";
}

export function SyncSettingsPanel() {
  const sync = useSyncStore();
  const look = useSyncLook();
  const forgottenUrl = useForgottenSetup();
  const hasMasterPassword = useCredentialStore((s) => s.vaultConfig?.has_master_password === 1);
  const settings = useSettingsStore((s) => s.settings);
  const saveSetting = useSettingsStore((s) => s.saveSetting);
  const isOn = (key: string) => settings[key] !== "false";
  const saveSwitch = (key: string) => (on: boolean) => void saveSetting(key, String(on));

  const [url, setUrl] = useState(forgottenUrl);
  const [token, setToken] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    latency_ms?: number;
    error?: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [showSetupInfo, setShowSetupInfo] = useState(false);
  const [setupTab, setSetupTab] = useState<SetupTab>("quick");

  const syncing = sync.status === "syncing";
  const problem = sync.enabled && sync.error ? describeSyncError(sync.error) : null;

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      setTestResult(
        await invoke<{ ok: boolean; latency_ms: number }>("test_sync_connection", {
          url: url.trim(),
          token: token.trim(),
        }),
      );
    } catch (err) {
      setTestResult({ ok: false, error: errorText(err) });
    } finally {
      setTesting(false);
    }
  };

  const confirmWithoutPassword = () =>
    hasMasterPassword ||
    confirmAction({
      title: "Turn on sync without a master password?",
      description:
        "Saved credentials are locked to this computer until you set a master password. Your other devices will show them, but can't read their secrets. You can set one now under Settings, Credential Vault.",
      confirmLabel: "Turn on anyway",
    });

  const handleEnable = async (syncUrl: string, syncToken: string | null) => {
    if (busy) return;
    setBusy(true);
    setFailure("");
    try {
      if (!(await confirmWithoutPassword())) return;
      await enableSync(syncUrl, syncToken);
      setToken("");
      setTestResult(null);
      toast.success("Sync is on");
    } catch (err) {
      const { title, hint } = describeSyncError(errorText(err));
      setFailure(`${title}. ${hint}`);
    } finally {
      setBusy(false);
    }
  };

  const handleDisable = async () => {
    if (busy) return;
    setBusy(true);
    setFailure("");
    try {
      const confirmed = await confirmAction({
        title: "Turn off sync?",
        description: sync.read_only
          ? "Your synced data isn't on this device, so you go on with the local copy from before sync was turned on. The synced data stays in your Turso database."
          : "Your data is copied to this device first. After that, changes here and on your other devices no longer reach each other. The Turso database is not deleted.",
        confirmLabel: "Turn off sync",
        destructive: sync.read_only,
      });
      if (!confirmed) return;
      try {
        await disableSync(false);
      } catch (err) {
        if (!errorText(err).startsWith("The last sync failed")) throw err;
        const goOn = await confirmAction({
          title: "Turn off sync without the latest changes?",
          description:
            "The last sync failed, so recent changes may be missing on this device. They stay in your Turso database. You can cancel and try again when the server can be reached.",
          confirmLabel: "Turn off anyway",
          destructive: true,
        });
        if (!goOn) return;
        await disableSync(true);
      }
      setUrl("");
      toast.success(sync.read_only ? "Sync is off" : "Sync is off. Your data is on this device.");
    } catch (err) {
      setFailure(`Sync is still on. ${errorText(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleInterval = (minutes: number) => {
    setSyncInterval(minutes).catch((err) =>
      toastError("Couldn't change the sync interval", err, () => handleInterval(minutes)),
    );
  };

  return (
    <div className="space-y-4 rounded-xl border border-border/60 bg-card p-4">
      {/* Status header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <RefreshCw className="h-4 w-4 text-muted-foreground" />
          <span className="text-sm font-medium">Status</span>
        </div>
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          {syncing ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <span className={cn("h-2 w-2 rounded-full", look.dot)} />
          )}
          {look.label}
        </span>
      </div>

      {/* macOS Local Dev settings are intentionally excluded from the sync
          replica. Device-specific paths (nginx binary, PHP-FPM socket, MariaDB
          datadir) would create cross-device conflicts. Say so here so users
          don't expect to find Local Dev state on a second machine. */}
      {isMacOS() && (
        <div className="flex items-start gap-2 rounded-lg border border-sky-500/20 bg-sky-500/5 px-3 py-2 text-xs text-sky-900 dark:text-sky-200">
          <HardDrive className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <p>
            Local Dev configuration is <strong>device-specific</strong> and is not synced.
            The runtime directory (<code className="font-mono">~/Library/Application
            Support/Badami/local-dev</code>), binary paths, nginx / PHP-FPM / MariaDB
            settings, sites, parks and TLS state stay on this machine.
          </p>
        </div>
      )}

      {sync.enabled && sync.last_synced_at && (
        <p className="text-xs text-muted-foreground">
          Last synced: {dayjs(sync.last_synced_at).fromNow()}
          {sync.duration_ms != null && ` (${sync.duration_ms} ms)`}
        </p>
      )}

      {problem && (
        <div role="alert" className="rounded-lg border border-red-500/20 bg-red-500/5 px-3 py-2">
          <p className="text-xs text-red-500">{problem.title}</p>
          <p className="mt-1 break-words text-xs text-muted-foreground">{problem.hint}</p>
        </div>
      )}

      {sync.read_only && (
        <p className="rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs">
          Your synced data isn't on this device yet. You see the local copy from before sync was
          turned on, and changes are off until the download works.
        </p>
      )}

      {failure && (
        <p
          role="alert"
          className="break-words rounded-lg border border-red-500/20 bg-red-500/5 px-3 py-2 text-xs text-red-500"
        >
          {failure}
        </p>
      )}

      <Separator />

      {!sync.enabled ? (
        <>
          {/* Setup tabs */}
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">
              Sync your data across devices using Turso (SQLite cloud).
            </p>

            {forgottenUrl && (
              <div className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs">
                <p>
                  <span className="font-medium">Sync needs attention.</span> It was set up with{" "}
                  <span className="break-all font-mono">{forgottenUrl}</span>, but is not running.
                </p>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    className="h-7 text-xs"
                    disabled={busy}
                    onClick={() => void handleEnable(forgottenUrl, null)}
                  >
                    {busy ? "Connecting..." : "Reconnect"}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 text-xs"
                    disabled={busy}
                    onClick={() => void saveSetting("sync_enabled", "false")}
                  >
                    Leave sync off
                  </Button>
                </div>
              </div>
            )}

            {!hasMasterPassword && (
              <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
                <div className="space-y-1.5">
                  <p>
                    You have no master password, so saved credentials can only be read on this
                    computer. Set one before you turn on sync.
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs"
                    onClick={() => openSettings("vault")}
                  >
                    Set a master password
                  </Button>
                </div>
              </div>
            )}

            {/* Tab switcher */}
            <div className="flex gap-1 rounded-lg bg-muted/30 p-0.5">
              <button
                onClick={() => setSetupTab("quick")}
                className={cn(
                  "flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                  setupTab === "quick"
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Rocket className="h-3 w-3" />
                Quick Setup
              </button>
              <button
                onClick={() => setSetupTab("manual")}
                className={cn(
                  "flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                  setupTab === "manual"
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Settings2 className="h-3 w-3" />
                Manual Setup
              </button>
            </div>

            {setupTab === "quick" ? (
              <TursoDatabaseCreator
                onUseDatabase={(dbUrl, dbToken) => {
                  setUrl(dbUrl);
                  setToken(dbToken);
                  setSetupTab("manual");
                  setTestResult(null);
                  setFailure("");
                }}
              />
            ) : (
              <>
                <div className="flex items-center justify-end">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 gap-1 px-2 text-xs"
                    onClick={() => setShowSetupInfo(!showSetupInfo)}
                  >
                    <Info className="h-3 w-3" />
                    How to setup
                  </Button>
                </div>

                {showSetupInfo && (
                  <div className="rounded-lg border border-border/40 bg-muted/20 p-3 text-xs text-muted-foreground space-y-1">
                    <p className="font-medium text-foreground">Setup guide:</p>
                    <ol className="list-decimal list-inside space-y-0.5">
                      <li>
                        Create a free account at{" "}
                        <span className="font-mono text-primary">turso.tech</span>
                      </li>
                      <li>Create a new database from the Turso dashboard</li>
                      <li>Generate an auth token for that database</li>
                      <li>Paste the database URL and token below</li>
                    </ol>
                    <p className="pt-1">
                      Use the same URL and token on all your devices to sync data
                      between them.
                    </p>
                  </div>
                )}

            <div>
              <Label htmlFor="sync-url" className="text-xs">
                Turso Database URL
              </Label>
              <Input
                id="sync-url"
                value={url}
                onChange={(e) => {
                  setUrl(e.target.value);
                  setTestResult(null);
                  setFailure("");
                }}
                placeholder="libsql://your-db.turso.io"
                className="mt-1 h-8 text-sm font-mono"
              />
            </div>

            <div>
              <Label htmlFor="sync-token" className="text-xs">
                Auth Token
              </Label>
              <div className="relative mt-1">
                <Input
                  id="sync-token"
                  type={showToken ? "text" : "password"}
                  value={token}
                  onChange={(e) => {
                    setToken(e.target.value);
                    setTestResult(null);
                    setFailure("");
                  }}
                  placeholder="eyJhbGciOiJFZERTQSIs..."
                  className="h-8 pr-9 text-sm font-mono"
                />
                <button
                  type="button"
                  aria-label={showToken ? "Hide token" : "Show token"}
                  onClick={() => setShowToken(!showToken)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  {showToken ? (
                    <EyeOff className="h-3.5 w-3.5" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
            </div>

            {/* Test result */}
            {testResult && (
              <div
                className={`rounded-lg border px-3 py-2 text-xs ${
                  testResult.ok
                    ? "border-green-500/20 bg-green-500/5 text-green-600 dark:text-green-400"
                    : "border-red-500/20 bg-red-500/5 text-red-500"
                }`}
              >
                {testResult.ok ? (
                  <span className="flex items-center gap-1.5">
                    <Check className="h-3 w-3" />
                    Connected ({testResult.latency_ms}ms latency)
                  </span>
                ) : (
                  <span className="flex items-center gap-1.5">
                    <AlertCircle className="h-3 w-3" />
                    {testResult.error}
                  </span>
                )}
              </div>
            )}

            <p className="text-xs text-muted-foreground">
              Turning on sync uploads the data on this device. Badami can't be used while that runs,
              which can take a few minutes. After that, you can read everything while offline, but
              saving changes needs a connection.
            </p>

            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                className="text-xs"
                onClick={() => void handleTest()}
                disabled={testing || busy || !url.trim() || !token.trim()}
              >
                {testing ? (
                  <>
                    <Loader2 className="mr-1.5 h-3 w-3 animate-spin" />
                    Testing...
                  </>
                ) : (
                  <>
                    <Wifi className="mr-1.5 h-3 w-3" />
                    Test Connection
                  </>
                )}
              </Button>
              <Button
                size="sm"
                className="text-xs"
                onClick={() => void handleEnable(url.trim(), token.trim())}
                disabled={busy || testing || !url.trim() || !token.trim()}
              >
                {busy ? (
                  <>
                    <Loader2 className="mr-1.5 h-3 w-3 animate-spin" />
                    Uploading your data...
                  </>
                ) : (
                  "Turn on sync"
                )}
              </Button>
            </div>
              </>
            )}
          </div>
        </>
      ) : (
        <>
          {/* Sync enabled — show config + controls */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs font-medium">Database</p>
                <p className="text-xs text-muted-foreground font-mono truncate max-w-[300px]">
                  {sync.url}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 gap-1.5 text-xs"
                  onClick={() => void syncNow()}
                  disabled={syncing || busy}
                >
                  {syncing ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3 w-3" />
                  )}
                  Sync now
                </Button>
              </div>
            </div>

            {/* Sync stats */}
            {sync.sync_db_size > 0 && (
              <p className="text-xs text-muted-foreground">
                Size on this device: {formatBytes(sync.sync_db_size)}
              </p>
            )}

            <Separator />

            {/* Sync interval */}
            <div className="flex items-center justify-between">
              <Label className="text-sm">Sync interval</Label>
              <Select
                value={String(sync.interval_minutes)}
                onValueChange={(v) => handleInterval(Number(v))}
              >
                <SelectTrigger className="w-32">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="0">Manual only</SelectItem>
                  <SelectItem value="1">Every 1 min</SelectItem>
                  <SelectItem value="5">Every 5 min</SelectItem>
                  <SelectItem value="15">Every 15 min</SelectItem>
                  <SelectItem value="30">Every 30 min</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <Separator />

            {/* Toggles */}
            <div className="flex items-center justify-between">
              <div>
                <Label htmlFor="sync-on-launch" className="text-sm">
                  Sync on app launch
                </Label>
                <p className="text-xs text-muted-foreground">
                  Pull latest data when Badami starts
                </p>
              </div>
              <Switch
                id="sync-on-launch"
                checked={isOn("sync_on_launch")}
                onCheckedChange={saveSwitch("sync_on_launch")}
              />
            </div>

            <Separator />

            <div className="flex items-center justify-between">
              <div>
                <Label htmlFor="sync-on-close" className="text-sm">
                  Sync on app close
                </Label>
                <p className="text-xs text-muted-foreground">
                  Get the latest changes before Badami quits
                </p>
              </div>
              <Switch
                id="sync-on-close"
                checked={isOn("sync_on_close")}
                onCheckedChange={saveSwitch("sync_on_close")}
              />
            </div>

            <Separator />

            <div className="flex items-center justify-between">
              <div>
                <Label htmlFor="sync-show-status" className="text-sm">
                  Show sync status in sidebar
                </Label>
                <p className="text-xs text-muted-foreground">
                  Display sync indicator at the bottom of the sidebar
                </p>
              </div>
              <Switch
                id="sync-show-status"
                checked={isOn("sync_show_status")}
                onCheckedChange={saveSwitch("sync_show_status")}
              />
            </div>

            <Separator />

            {/* Disable sync */}
            <Button
              variant="outline"
              size="sm"
              className="text-xs text-destructive hover:text-destructive"
              disabled={busy || syncing}
              onClick={() => void handleDisable()}
            >
              {busy && <Loader2 className="mr-1.5 h-3 w-3 animate-spin" />}
              Turn off sync
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
