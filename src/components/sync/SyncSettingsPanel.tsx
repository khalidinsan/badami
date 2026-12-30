import { useState } from "react";
import {
  CloudOff,
  Database,
  HardDrive,
  KeyRound,
  LogOut,
  PanelLeft,
  RefreshCw,
  Rocket,
  Timer,
} from "lucide-react";
import { Notice } from "@/components/settings/Notice";
import { SwitchSetting } from "@/components/settings/SettingFields";
import { SettingsRow, SettingsSection } from "@/components/settings/SettingsSection";
import { useSaved } from "@/components/settings/useSaved";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { confirmAction } from "@/lib/confirm";
import { errorText, toastError } from "@/lib/errors";
import { isMacOS } from "@/lib/platform";
import { useActivityStore } from "@/stores/activityStore";
import { useCredentialStore } from "@/stores/credentialStore";
import { useSettingsStore } from "@/stores/settingsStore";
import {
  describeSyncError,
  disableSync,
  enableSync,
  LAST_SYNC_FAILED,
  setSyncInterval,
  useSyncStore,
} from "@/stores/syncStore";
import { ChangeTokenDialog } from "./ChangeTokenDialog";
import { SyncHero } from "./SyncHero";
import { SyncSetup } from "./SyncSetup";

/** Older versions kept the sync setup in the settings table. */
function useForgottenSetup() {
  const settings = useSettingsStore((s) => s.settings);
  const enabled = useSyncStore((s) => s.enabled);
  return !enabled && settings.sync_enabled === "true" ? (settings.sync_turso_url ?? "") : "";
}

export function SyncSettingsPanel() {
  const sync = useSyncStore();
  const forgottenUrl = useForgottenSetup();
  const hasMasterPassword = useCredentialStore((s) => s.vaultConfig?.has_master_password === 1);
  const saveSetting = useSettingsStore((s) => s.saveSetting);
  // From the store, so it is still known after leaving this page and coming back
  const running = useActivityStore((s) =>
    s.activities.find((a) => a.id === "sync" && (a.state === "working" || a.state === "slow")),
  );
  /** Also while the user is asked something */
  const [handling, setHandling] = useState(false);
  const [changingToken, setChangingToken] = useState(false);
  const [failure, setFailure] = useState<{ title: string; text: string } | null>(null);
  const busy = handling || !!running;

  const confirmWithoutPassword = () =>
    hasMasterPassword ||
    confirmAction({
      title: "Turn on sync without a master password?",
      description:
        "Saved credentials are locked to this computer until you set a master password. Your other devices will show their names, but can't read their secrets. You can set one now under Settings, Credential vault.",
      confirmLabel: "Turn on anyway",
    });

  const handleEnable = async (url: string, token: string | null) => {
    if (busy) return;
    setHandling(true);
    setFailure(null);
    try {
      if (!(await confirmWithoutPassword())) return;
      await enableSync(url, token);
    } catch (err) {
      const { title, hint } = describeSyncError(errorText(err));
      setFailure({ title: "Sync is still off", text: `${title}. ${hint}` });
    } finally {
      setHandling(false);
    }
  };

  const handleDisable = async () => {
    if (busy) return;
    setHandling(true);
    setFailure(null);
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
        if (!errorText(err).startsWith(LAST_SYNC_FAILED)) throw err;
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
    } catch (err) {
      setFailure({ title: "Sync is still on", text: errorText(err) });
    } finally {
      setHandling(false);
    }
  };

  return (
    <>
      <SyncHero running={running} />

      {failure && (
        <Notice tone="danger" title={failure.title}>
          {failure.text}
        </Notice>
      )}

      {forgottenUrl && (
        <Notice
          tone="warning"
          title="Sync needs attention"
          actions={
            <>
              <Button size="sm" loading={busy} onClick={() => void handleEnable(forgottenUrl, null)}>
                <RefreshCw />
                {busy ? "Connecting" : "Reconnect"}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => void saveSetting("sync_enabled", "false")}
              >
                Leave sync off
              </Button>
            </>
          }
        >
          It was set up with <span className="font-mono break-all">{forgottenUrl}</span>, but is not
          running.
        </Notice>
      )}

      {sync.enabled ? (
        <>
          <SettingsSection title="When to sync" icon={Timer}>
            <IntervalSetting />
            <SwitchSetting
              settingKey="sync_on_launch"
              label="Sync on app launch"
              desc="Get the latest data when Badami starts"
              icon={Rocket}
              defaultValue
            />
            <SwitchSetting
              settingKey="sync_on_close"
              label="Sync on app close"
              desc="Get the latest changes before Badami quits"
              icon={LogOut}
              defaultValue
            />
            <SwitchSetting
              settingKey="sync_show_status"
              label="Show sync status in sidebar"
              desc="At the bottom of the sidebar"
              icon={PanelLeft}
              defaultValue
            />
          </SettingsSection>

          <SettingsSection title="Database" icon={Database}>
            <SettingsRow
              label="Turso database"
              desc={
                <>
                  <span className="block font-mono break-all">{sync.url}</span>
                  {sync.sync_db_size > 0 && `${formatBytes(sync.sync_db_size)} on this device`}
                </>
              }
              icon={Database}
            >
              {null}
            </SettingsRow>
            <SettingsRow
              label="Access token"
              desc="Use a new one when the old one expired or was revoked"
              icon={KeyRound}
            >
              <Button
                variant="outline"
                size="sm"
                disabled={busy || sync.status === "syncing"}
                onClick={() => setChangingToken(true)}
              >
                Change token
              </Button>
            </SettingsRow>
            <SettingsRow
              label="Turn off sync"
              desc="Your data stays on this device, and the Turso database is not deleted"
              icon={CloudOff}
            >
              <Button
                variant="destructive"
                size="sm"
                loading={busy}
                disabled={sync.status === "syncing"}
                onClick={() => void handleDisable()}
              >
                {handling ? "Turning off sync" : busy || sync.status === "syncing" ? "Syncing" : "Turn off sync"}
              </Button>
            </SettingsRow>
          </SettingsSection>
          {changingToken && <ChangeTokenDialog onClose={() => setChangingToken(false)} />}
        </>
      ) : (
        <SyncSetup
          initialUrl={forgottenUrl}
          hasMasterPassword={hasMasterPassword}
          busy={busy}
          onEnable={(url, token) => void handleEnable(url, token)}
          onEdit={() => setFailure(null)}
        />
      )}

      {/* macOS Local Dev settings are intentionally excluded from the sync
          replica. Device-specific paths (nginx binary, PHP-FPM socket, MariaDB
          datadir) would create cross-device conflicts. Say so here so users
          don't expect to find Local Dev state on a second machine. */}
      {isMacOS() && (
        <Notice
          tone="info"
          icon={HardDrive}
          title="Local Dev stays on this Mac"
          className="elev-card bg-card"
        >
          The runtime directory (
          <code className="font-mono text-xs">~/Library/Application Support/Badami/local-dev</code>),
          binary paths, nginx, PHP-FPM, and MariaDB settings, sites, parks, and TLS state are not
          synced.
        </Notice>
      )}
    </>
  );
}

function IntervalSetting() {
  const minutes = useSyncStore((s) => s.interval_minutes);
  const { saved, markSaved } = useSaved();
  const change = (next: number) => {
    setSyncInterval(next).then(markSaved, (err) =>
      toastError("Couldn't change the sync interval", err, () => change(next)),
    );
  };
  return (
    <SettingsRow
      label="Sync interval"
      desc="How often Badami syncs in the background"
      icon={RefreshCw}
      htmlFor="sync-interval"
      saved={saved}
    >
      <Select value={String(minutes)} onValueChange={(v) => change(Number(v))}>
        <SelectTrigger id="sync-interval" className="w-36">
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
    </SettingsRow>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
