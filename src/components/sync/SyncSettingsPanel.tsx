import { useState } from "react";
import {
  Cloud,
  CloudAlert,
  CloudOff,
  Database,
  HardDrive,
  KeyRound,
  LogOut,
  PanelLeft,
  RefreshCw,
  Rocket,
} from "lucide-react";
import { Notice } from "@/components/settings/Notice";
import { SwitchSetting } from "@/components/settings/SettingFields";
import { DangerZone, SettingsRow, SettingsSection } from "@/components/settings/SettingsSection";
import { openSettings } from "@/components/settings/openSettings";
import { NoticeSlot } from "@/components/ui/notice";
import { useSettingAction } from "@/components/settings/useSettingAction";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { askQuestion, confirmAction } from "@/lib/confirm";
import { errorText } from "@/lib/errors";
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

  const confirmWithoutPassword = async () => {
    if (hasMasterPassword) return true;
    const answer = await askQuestion({
      title: "Turn on sync without a master password?",
      description:
        "Your other computers will show the names of your credentials, but can't read their secrets.",
      icon: Cloud,
      tone: "amber",
      destructive: true,
      altLabel: "Set a password first",
      confirmLabel: "Turn on anyway",
    });
    if (answer === "alt") openSettings("vault");
    return answer === "confirm";
  };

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
          ? "Your synced data isn't here, so you go on with the old copy from before sync was turned on. The synced data stays in your Turso database."
          : "Your data is copied here first and stays. Later changes don't reach your other computers. The Turso database is not deleted.",
        icon: CloudOff,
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
            "The last sync failed, so recent changes may be missing here. They stay in your Turso database.",
          icon: CloudAlert,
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

      <NoticeSlot>
        {failure && (
          <Notice tone="danger" title={failure.title}>
            {failure.text}
          </Notice>
        )}
      </NoticeSlot>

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
          <SettingsSection title="When to sync">
            <IntervalSetting />
            <SwitchSetting
              settingKey="sync_on_launch"
              label="When Badami starts"
              desc="Get the latest changes"
              icon={Rocket}
              defaultValue
            />
            <SwitchSetting
              settingKey="sync_on_close"
              label="When Badami closes"
              desc="Get the latest changes before it quits"
              icon={LogOut}
              defaultValue
            />
            <SwitchSetting
              settingKey="sync_show_status"
              label="Show it in the sidebar"
              desc="At the bottom"
              icon={PanelLeft}
              defaultValue
            />
          </SettingsSection>

          <SettingsSection title="Database">
            <SettingsRow
              label="Turso"
              desc={<span className="font-mono break-all">{sync.url}</span>}
              icon={Database}
            />
            <SettingsRow
              label="Access token"
              desc="Use a new one when the old one expired"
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
          </SettingsSection>
          <DangerZone>
            <SettingsRow
              label="Turn off sync"
              desc="Your data stays here, and the Turso database stays too"
              icon={CloudOff}
            >
              <Button
                variant={sync.read_only ? "destructive" : "outline"}
                size="sm"
                loading={busy}
                disabled={sync.status === "syncing"}
                onClick={() => void handleDisable()}
              >
                {handling ? "Turning off sync" : busy || sync.status === "syncing" ? "Syncing" : "Turn off sync"}
              </Button>
            </SettingsRow>
          </DangerZone>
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
          className="bg-track text-ink-2"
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
  const { row, run } = useSettingAction();
  return (
    <SettingsRow
      label="Interval"
      desc="In the background"
      icon={RefreshCw}
      htmlFor="sync-interval"
      {...row}
    >
      <Select value={String(minutes)} onValueChange={(v) => void run("Couldn't change it", () => setSyncInterval(Number(v)))}>
        <SelectTrigger id="sync-interval" className="w-48">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="0">Manual only</SelectItem>
          <SelectItem value="1">Every minute</SelectItem>
          <SelectItem value="5">Every 5 minutes</SelectItem>
          <SelectItem value="15">Every 15 minutes</SelectItem>
          <SelectItem value="30">Every 30 minutes</SelectItem>
        </SelectContent>
      </Select>
    </SettingsRow>
  );
}
