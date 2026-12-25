import { useId, useState } from "react";
import { Lock, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { LoadingState } from "@/components/ui/view-state";
import { SettingsRow as Row, SettingsSection as Section } from "@/components/settings/SettingsSection";
import { useMasterPassword } from "@/hooks/useMasterPassword";
import { useVault, vaultErrorText } from "@/hooks/useVault";
import { withDeviceKey } from "@/lib/deviceKey";
import { toastError } from "@/lib/errors";
import { useCredentialStore } from "@/stores/credentialStore";
import { VaultProblem } from "./VaultGate";

type Mode = "enable" | "change" | "remove";

export function VaultSettings() {
  const { vaultStatus, vaultConfig, hasMasterPassword } = useVault();
  const [mode, setMode] = useState<Mode | null>(null);

  if (vaultStatus === "unknown" || vaultStatus === "error") {
    return (
      <Section title="Credential Vault" icon={Lock}>
        {vaultStatus === "unknown" ? <LoadingState label="Opening the vault..." compact /> : <VaultProblem />}
      </Section>
    );
  }

  const changeAutoLock = async (minutes: string) => {
    try {
      await useCredentialStore.getState().setAutoLockMinutes(parseInt(minutes));
    } catch (err) {
      toastError("Couldn't change the auto-lock time", err);
    }
  };

  return (
    <Section title="Credential Vault" icon={Lock}>
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <ShieldCheck className={hasMasterPassword ? "h-4 w-4 text-green-500" : "h-4 w-4 text-muted-foreground"} />
          <div>
            <p className="text-sm font-medium">Master password</p>
            <p className="text-xs text-muted-foreground">
              {hasMasterPassword
                ? "On. The vault locks when you are idle."
                : "Off. Secrets are encrypted with a key that only this computer has."}
            </p>
          </div>
        </div>
        {!mode && (
          <div className="flex items-center gap-2">
            {hasMasterPassword ? (
              <>
                <Button variant="outline" size="sm" className="text-xs" onClick={() => setMode("change")}>Change</Button>
                <Button variant="outline" size="sm" className="text-xs text-destructive" onClick={() => setMode("remove")}>Remove</Button>
              </>
            ) : (
              <Button variant="outline" size="sm" className="text-xs" onClick={() => setMode("enable")}>Enable</Button>
            )}
          </div>
        )}
      </div>

      {mode && <MasterPasswordForm key={mode} mode={mode} onClose={() => setMode(null)} />}

      {hasMasterPassword && (
        <>
          <Separator />
          <Row label="Auto-lock" desc="Lock the vault after inactivity" htmlFor="vault-auto-lock">
            <Select value={String(vaultConfig?.auto_lock_minutes ?? 15)} onValueChange={changeAutoLock}>
              <SelectTrigger id="vault-auto-lock" className="w-28"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="5">5 min</SelectItem>
                <SelectItem value="10">10 min</SelectItem>
                <SelectItem value="15">15 min</SelectItem>
                <SelectItem value="30">30 min</SelectItem>
                <SelectItem value="60">1 hour</SelectItem>
              </SelectContent>
            </Select>
          </Row>
        </>
      )}

      {hasMasterPassword && vaultConfig?.password_hint && (
        <>
          <Separator />
          <Row label="Password hint">
            <span className="text-xs italic text-muted-foreground">"{vaultConfig.password_hint}"</span>
          </Row>
        </>
      )}
    </Section>
  );
}

const TEXT = {
  enable: { title: "Set a master password", action: "Enable", done: "Master password enabled" },
  change: { title: "Change the master password", action: "Change", done: "Master password changed" },
  remove: { title: "Remove the master password", action: "Remove", done: "Master password removed" },
};

function MasterPasswordForm({ mode, onClose }: { mode: Mode; onClose: () => void }) {
  const { vaultConfig } = useVault();
  const unreadable = useCredentialStore((s) => s.unreadableCount);
  const { processing, rekey } = useMasterPassword();
  const id = useId();
  const [currentPassword, setCurrentPassword] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [hint, setHint] = useState(mode === "change" ? (vaultConfig?.password_hint ?? "") : "");
  const [acknowledged, setAcknowledged] = useState(false);
  const [error, setError] = useState("");
  const text = TEXT[mode];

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
      const changed = await withDeviceKey(() =>
        rekey({
          currentPassword: mode === "enable" ? null : currentPassword,
          newPassword: mode === "remove" ? null : password,
          hint: mode === "remove" ? null : hint.trim() || null,
        }),
      );
      if (!changed) return;
      toast.success(text.done);
      onClose();
    } catch (err) {
      setError(vaultErrorText(err));
    }
  };

  const passwordInput = (
    label: string,
    value: string,
    onChange: (value: string) => void,
    autoFocus: boolean,
  ) => (
    <div className="space-y-1.5">
      <Label htmlFor={`${id}-${label}`} className="text-xs">{label}</Label>
      <Input
        id={`${id}-${label}`}
        type="password"
        value={value}
        onChange={(e) => { onChange(e.target.value); setError(""); }}
        readOnly={processing}
        className="h-8 text-sm"
        autoFocus={autoFocus}
      />
    </div>
  );

  return (
    <form
      className={
        mode === "remove"
          ? "space-y-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3"
          : "space-y-3 rounded-lg border border-border/40 bg-muted/20 p-3"
      }
      onSubmit={(e) => { e.preventDefault(); submit(); }}
    >
      <p className="text-xs font-medium">{text.title}</p>
      {mode === "remove" && (
        <p className="text-xs text-muted-foreground">
          Your credentials will open without a password on this computer.
        </p>
      )}
      {unreadable > 0 && (
        <p className="text-xs text-yellow-600">
          {unreadable === 1 ? "1 saved secret" : `${unreadable} saved secrets`} can't be decrypted now. If
          another password opens them, unlock the vault with that one and copy them first. They can't
          be recovered after this change.
        </p>
      )}
      {mode !== "enable" && passwordInput("Current password", currentPassword, setCurrentPassword, true)}
      {mode !== "remove" && (
        <>
          {passwordInput("New password (at least 8 characters)", password, setPassword, mode === "enable")}
          {passwordInput("Repeat the new password", confirmPassword, setConfirmPassword, false)}
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-hint`} className="text-xs">Hint (optional, shown on the lock screen)</Label>
            <Input id={`${id}-hint`} value={hint} onChange={(e) => { setHint(e.target.value); setError(""); }} readOnly={processing} className="h-8 text-sm" />
          </div>
          <p className="text-xs text-muted-foreground">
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
          <Label htmlFor={`${id}-acknowledge`} className="text-xs font-normal">
            I understand, and I have stored my password safely
          </Label>
        </div>
      )}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      <div className="flex items-center justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" className="text-xs" onClick={onClose} disabled={processing}>Cancel</Button>
        <Button
          type="submit"
          variant={mode === "remove" ? "destructive" : "default"}
          size="sm"
          className="text-xs"
          disabled={processing || (mode === "enable" && !acknowledged)}
        >
          {processing ? "Encrypting your secrets..." : text.action}
        </Button>
      </div>
    </form>
  );
}
