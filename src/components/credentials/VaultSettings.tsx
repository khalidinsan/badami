import { useId, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Clock, Fingerprint, HardDriveDownload, History, KeyRound, Lightbulb, Lock, Moon, ShieldCheck, ShieldOff, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { LoadingState } from "@/components/ui/view-state";
import { Notice } from "@/components/settings/Notice";
import { SettingsRow as Row, SettingsSection as Section } from "@/components/settings/SettingsSection";
import { openSettings } from "@/components/settings/openSettings";
import { useSaved } from "@/components/settings/useSaved";
import { useMasterPassword } from "@/hooks/useMasterPassword";
import { useVault, vaultErrorText } from "@/hooks/useVault";
import { withDeviceKey } from "@/lib/deviceKey";
import { toastError } from "@/lib/errors";
import { isMacOS } from "@/lib/platform";
import { useActivityStore } from "@/stores/activityStore";
import { useCredentialStore, type VaultChange } from "@/stores/credentialStore";
import { useSyncStore } from "@/stores/syncStore";
import { confirmPurge } from "./itemActions";
import { openTrash, openVaultDialog } from "./credentialsView";
import { ChangeResult, PendingChange } from "./VaultChangeResult";
import { OtherComputers } from "./VaultDialogs";
import { ExportDialog } from "./ExportDialog";
import { ImportDialog } from "./ImportDialog";
import { VaultLocked } from "./VaultLocked";
import { VaultFrame } from "./VaultFrame";
import { VaultProblem } from "./VaultGate";

type Mode = "enable" | "change" | "remove";

export function VaultSettings() {
  const { vaultStatus, vaultConfig, hasMasterPassword, canUpgrade, hasNewFormat } = useVault();
  const format = useCredentialStore((s) => s.format);
  const cleanupPending = useCredentialStore((s) => s.cleanupPending);
  const synced = useSyncStore((s) => s.enabled);
  const pending = useCredentialStore((s) => s.pendingChange);
  const [mode, setMode] = useState<Mode | null>(null);
  const biometric = useCredentialStore((s) => s.biometric);
  const trash = useCredentialStore((s) => s.trash);
  const [dialog, setDialog] = useState<"import" | "export" | null>(null);
  const [touchIdBusy, setTouchIdBusy] = useState(false);
  const autoLock = useSaved();
  const sleep = useSaved();
  const unlocked = vaultStatus === "unlocked";

  if (vaultStatus === "unknown" || vaultStatus === "error") {
    return (
      <Section title="Credential vault" icon={Lock}>
        {vaultStatus === "unknown" ? <LoadingState label="Opening the vault" compact /> : <VaultProblem />}
        {hasNewFormat && <BackupsRow />}
      </Section>
    );
  }

  const autoLockMinutes = vaultConfig?.auto_lock_minutes ?? 15;
  const lockOnSleep = vaultConfig?.lock_on_sleep !== 0;
  const changeOptions = async (
    options: Partial<{ autoLockMinutes: number; lockOnSleep: boolean }>,
    saved: ReturnType<typeof useSaved>,
  ) => {
    try {
      await useCredentialStore.getState().setVaultOptions({ autoLockMinutes, lockOnSleep, ...options });
      saved.markSaved();
    } catch (err) {
      toastError("Couldn't change when the vault locks", err);
    }
  };
  const changeTouchId = async (enabled: boolean) => {
    setTouchIdBusy(true);
    try {
      await useCredentialStore.getState().setTouchId(enabled);
    } catch (err) {
      if (err !== "CANCELLED") toastError("Couldn't change Touch ID", err);
    } finally {
      setTouchIdBusy(false);
    }
  };

  return (
    <Section title="Credential vault" icon={Lock}>
      {!mode && <PendingChange />}
      <Row
        label="Master password"
        icon={hasMasterPassword ? ShieldCheck : ShieldOff}
        desc={
          hasMasterPassword
            ? "The vault asks for it, and locks when you are away."
            : "Secrets are encrypted with a key that only this computer has. Names, usernames, and addresses are readable. A master password encrypts those too."
        }
      >
        <Badge variant={hasMasterPassword ? "success" : "secondary"}>{hasMasterPassword ? "On" : "Off"}</Badge>
        {!mode &&
          !pending &&
          (hasMasterPassword ? (
            <div className="flex items-center gap-2">
              <Button variant="secondary" size="sm" onClick={() => setMode("change")}>Change</Button>
              <Button variant="destructive" size="sm" onClick={() => setMode("remove")}>Remove</Button>
            </div>
          ) : (
            <Button size="sm" onClick={() => setMode("enable")}>Set a password</Button>
          ))}
      </Row>

      <AnimatePresence initial={false} mode="wait">
        {mode && (
          <motion.div
            key={mode}
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16, ease: "easeOut" }}
          >
            <MasterPasswordForm mode={mode} onClose={() => setMode(null)} />
          </motion.div>
        )}
      </AnimatePresence>

      {hasMasterPassword && hasNewFormat && (
        <Row
          label="Names and addresses"
          icon={KeyRound}
          desc={
            format === 2
              ? [
                  "Encrypted too, with every value tied to its item.",
                  cleanupPending
                    ? "Old names are not removed from this computer yet. Badami tries again at the next start."
                    : "Old names are removed from this computer's database.",
                  synced && "Older versions can stay at the sync server for a while.",
                ]
                  .filter(Boolean)
                  .join(" ")
              : "Readable in the database. Upgrade the vault to encrypt them."
          }
        >
          <Badge variant={format === 2 ? "success" : "warning"}>{format === 2 ? "Encrypted" : "Readable"}</Badge>
          {format === 1 && !pending && (
            <Button size="sm" disabled={!canUpgrade} onClick={() => openVaultDialog("upgrade")}>
              {canUpgrade ? "Encrypt them" : "Unlock first"}
            </Button>
          )}
        </Row>
      )}

      {hasMasterPassword && biometric.supported && (
        <Row
          label="Touch ID"
          icon={Fingerprint}
          htmlFor="vault-touch-id"
          desc={
            biometric.available || biometric.enabled
              ? "Opens the vault with your fingerprint instead of the master password. It keeps out people at your Mac, not other software running under your account: the key is kept in the macOS keychain."
              : "Add a fingerprint in the settings of your Mac first, or open the lid."
          }
        >
          {!unlocked && !biometric.enabled && <span className="text-xs text-muted-foreground">Unlock first</span>}
          <Switch
            id="vault-touch-id"
            checked={biometric.enabled}
            disabled={touchIdBusy || (!biometric.enabled && (!biometric.available || !unlocked))}
            onCheckedChange={(on) => void changeTouchId(on)}
          />
        </Row>
      )}

      {hasMasterPassword && (
        <>
          <Row
            label="Auto lock"
            icon={Clock}
            desc={
              autoLockMinutes === 0
                ? "The vault stays open until you lock it or close Badami"
                : "How long you can be away before the vault locks"
            }
            htmlFor="vault-auto-lock"
            saved={autoLock.saved}
          >
            <Select
              value={String(autoLockMinutes)}
              onValueChange={(minutes) => void changeOptions({ autoLockMinutes: Number(minutes) }, autoLock)}
            >
              <SelectTrigger id="vault-auto-lock" className="w-48"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="1">After 1 minute</SelectItem>
                <SelectItem value="5">After 5 minutes</SelectItem>
                <SelectItem value="10">After 10 minutes</SelectItem>
                <SelectItem value="15">After 15 minutes</SelectItem>
                <SelectItem value="30">After 30 minutes</SelectItem>
                <SelectItem value="60">After 1 hour</SelectItem>
                <SelectItem value="0">When the app closes</SelectItem>
              </SelectContent>
            </Select>
          </Row>
          <Row
            label="Lock on sleep"
            icon={Moon}
            desc={
              isMacOS()
                ? "Also when the screen is locked, whatever the time above"
                : "When the computer goes to sleep, whatever the time above"
            }
            htmlFor="vault-lock-on-sleep"
            saved={sleep.saved}
          >
            <Switch
              id="vault-lock-on-sleep"
              checked={lockOnSleep}
              onCheckedChange={(on) => void changeOptions({ lockOnSleep: on }, sleep)}
            />
          </Row>
        </>
      )}

      {hasMasterPassword && vaultConfig?.password_hint && (
        <Row label="Password hint" icon={Lightbulb} desc="Shown on the lock screen">
          <span className="max-w-60 text-[13px] break-words text-ink-2">{vaultConfig.password_hint}</span>
        </Row>
      )}

      {hasNewFormat && <BackupsRow />}

      {unlocked ? (
        <>
          <Row
            label="Import and export"
            icon={HardDriveDownload}
            desc="From a browser or another password manager, or a copy of your vault"
          >
            <Button variant="secondary" size="sm" onClick={() => setDialog("import")}>Import</Button>
            <Button variant="secondary" size="sm" onClick={() => setDialog("export")}>Export</Button>
          </Row>
          <Row
            label="Trash"
            icon={Trash2}
            desc={
              trash.length === 0
                ? "Empty. Items stay here for 30 days."
                : `${trash.length} ${trash.length === 1 ? "item" : "items"}. Each is deleted for good after 30 days, unless something in Badami still uses it.`
            }
          >
            {trash.length > 0 && (
              <>
                <Button variant="secondary" size="sm" onClick={openTrash}>Show</Button>
                <Button variant="destructive" size="sm" onClick={() => void confirmPurge(trash)}>Empty</Button>
              </>
            )}
          </Row>
        </>
      ) : (
        <VaultLocked
          text="Import, export, and the trash need the open vault."
          reason="Unlock the vault to change its settings."
        />
      )}
      {dialog === "import" && unlocked && <ImportDialog onClose={() => setDialog(null)} />}
      {dialog === "export" && unlocked && <ExportDialog ids={null} onClose={() => setDialog(null)} />}
    </Section>
  );
}

/** Also while the vault doesn't open, when it is needed most */
function BackupsRow() {
  return (
    <Row
      label="Recovery copies"
      icon={History}
      desc="Encrypted copies of the whole vault on this computer, made before a big change"
    >
      <Button variant="secondary" size="sm" onClick={() => openVaultDialog("backups")}>Show</Button>
    </Row>
  );
}

const TEXT = {
  enable: { title: "Set a master password", action: "Set password", done: "Master password is on" },
  change: { title: "Change the master password", action: "Change password", done: "Master password changed" },
  remove: { title: "Remove the master password", action: "Remove password", done: "Master password removed" },
};

function MasterPasswordForm({ mode, onClose }: { mode: Mode; onClose: () => void }) {
  const { vaultConfig, hasNewFormat } = useVault();
  const unreadable = useCredentialStore((s) => s.unreadableCount);
  const format = useCredentialStore((s) => s.format);
  const { processing, rekey } = useMasterPassword();
  const id = useId();
  const [currentPassword, setCurrentPassword] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [hint, setHint] = useState(mode === "change" ? (vaultConfig?.password_hint ?? "") : "");
  const [acknowledged, setAcknowledged] = useState(false);
  const [othersReady, setOthersReady] = useState(false);
  const [ended, setEnded] = useState<VaultChange | null>(null);
  const [error, setError] = useState("");
  const text = TEXT[mode];
  const synced = useSyncStore((s) => s.enabled);
  const waiting =
    mode === "enable" && !acknowledged ? "Tick the boxes above to go on." : hasNewFormat && mode !== "remove" && synced && !othersReady ? "Tick the box about your other computers." : null;
  const form = useRef<HTMLFormElement>(null);

  /** The work itself, so the Island doesn't say it runs while a question is open */
  const encrypt = async () => {
    const { startActivity, dismissActivity } = useActivityStore.getState();
    startActivity({
      id: "vault",
      title: mode === "remove" ? "Removing the master password" : "Setting the master password",
      detail: "Encrypting your secrets again",
      onOpen: () => openSettings("vault"),
    });
    let change: VaultChange;
    try {
      change = await rekey({
        currentPassword: mode === "enable" ? null : currentPassword,
        newPassword: mode === "remove" ? null : password,
        hint: mode === "remove" ? null : hint.trim() || null,
      });
    } catch (err) {
      dismissActivity("vault");
      throw err;
    }
    // Only a checked result is a success
    if (change.state === "verified" || change.state === "saved") {
      useActivityStore.getState().finishActivity("vault", {
        title: text.done,
        detail: mode === "remove" ? "The vault opens without a password" : hasNewFormat ? "Everything in the vault is encrypted with it" : "Your secrets are encrypted with it",
      });
      onClose();
      return;
    }
    dismissActivity("vault");
    setEnded(change);
  };

  const submit = async () => {
    if (processing) return;
    if (mode !== "enable" && !currentPassword) return setError("Enter your current password.");
    if (mode !== "remove") {
      if (password.length < 8) return setError("Use at least 8 characters.");
      if (password !== confirmPassword) return setError("The new passwords don't match.");
      if (hint.trim() && hint.toLowerCase().includes(password.toLowerCase())) {
        return setError("The hint contains your password. Anyone can see the hint.");
      }
    }
    setError("");
    try {
      await withDeviceKey(encrypt);
    } catch (err) {
      setError(vaultErrorText(err));
      // The form shows the reason, unless the user went somewhere else
      if (!form.current) {
        useActivityStore.getState().failActivity("vault", {
          title: "Couldn't change the master password",
          detail: vaultErrorText(err),
          action: { label: "Open settings", run: () => openSettings("vault") },
        });
      }
    }
  };

  const passwordInput = (
    label: string,
    value: string,
    onChange: (value: string) => void,
    autoFocus: boolean,
  ) => (
    <div className="space-y-1.5">
      <Label htmlFor={`${id}-${label}`}>{label}</Label>
      <Input
        id={`${id}-${label}`}
        type="password"
        value={value}
        onChange={(e) => { onChange(e.target.value); setError(""); }}
        readOnly={processing}
        autoFocus={autoFocus}
      />
    </div>
  );

  if (ended && ended.state !== "rejected") {
    return (
      <ChangeResult
        change={ended}
        onChecked={(change) => (change.state === "verified" ? onClose() : setEnded(change))}
      />
    );
  }
  return (
    <form
      ref={form}
      className="space-y-3.5 rounded-2xl bg-well p-5"
      onSubmit={(e) => { e.preventDefault(); submit(); }}
    >
      {mode === "enable" ? (
        <VaultFrame
          title={text.title}
          description={
            hasNewFormat
              ? "One password opens your vault. It encrypts names, usernames, and addresses too, not only the secrets."
              : "One password opens your vault and encrypts your secrets. Names, usernames, and addresses stay readable in the database."
          }
          className="mx-auto max-w-sm pb-2"
        />
      ) : (
        <h3 className="font-display text-[17px] font-semibold">{text.title}</h3>
      )}
      {mode === "remove" && (
        <p className="text-[13px] text-ink-2">
          Your vault opens without a password on this computer
          {hasNewFormat && ", and names, usernames, and addresses are readable in the database again"}. This works only while sync is off.
        </p>
      )}
      {unreadable > 0 && (
        <Notice tone="warning">
          {unreadable === 1 ? "1 saved secret" : `${unreadable} saved secrets`} can't be decrypted now. If
          another password opens them, unlock the vault with that one first.{hasNewFormat && " The recovery copy keeps them as they are."}
        </Notice>
      )}
      {mode !== "enable" && passwordInput("Current password", currentPassword, setCurrentPassword, true)}
      {mode !== "remove" && (
        <>
          {passwordInput("New password (at least 8 characters)", password, setPassword, mode === "enable")}
          {passwordInput("Repeat the new password", confirmPassword, setConfirmPassword, false)}
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-hint`}>Hint (optional, shown on the lock screen)</Label>
            <Input id={`${id}-hint`} value={hint} onChange={(e) => { setHint(e.target.value); setError(""); }} readOnly={processing} />
          </div>
          <p className="text-[13px] text-ink-2">
            Badami can't recover a forgotten master password. Without it, your saved secrets are lost.
          </p>
        </>
      )}
      {mode === "enable" && (
        <div className="flex items-center gap-2">
          <Checkbox
            id={`${id}-acknowledge`}
            checked={acknowledged}
            onCheckedChange={(checked) => setAcknowledged(checked === true)}
            disabled={processing}
          />
          <Label htmlFor={`${id}-acknowledge`} className="font-normal">
            I understand, and I have stored my password safely
          </Label>
        </div>
      )}
      {hasNewFormat && mode !== "remove" && (
        <OtherComputers synced={synced} checked={othersReady} onChange={setOthersReady} disabled={processing} />
      )}
      {mode !== "remove" && (
        <p className="text-[13px] text-ink-2">
          {hasNewFormat && format === 1 && "This also encrypts names, usernames, and addresses, and takes them out of old notifications and saved steps in AI chats. "}
          {hasNewFormat && "Badami makes an encrypted recovery copy on this computer first, and tests it. "}
          Touch ID is turned off.
          {hasNewFormat && mode === "change" && " Your older copies stay, and open with the password of their time."}
        </p>
      )}
      {ended?.state === "rejected" && <ChangeResult change={ended} />}
      {error && <Notice tone="danger">{error}</Notice>}
      <div className="flex items-center justify-end gap-2">
        {waiting && <p className="min-w-0 flex-1 text-xs text-muted-foreground">{waiting}</p>}
        <Button type="button" variant="ghost" onClick={onClose} disabled={processing}>Cancel</Button>
        <Button
          type="submit"
          variant={mode === "remove" ? "destructive" : "default"}
          loading={processing}
          disabled={!!waiting}
        >
          {processing ? "Encrypting your secrets" : text.action}
        </Button>
      </div>
    </form>
  );
}
