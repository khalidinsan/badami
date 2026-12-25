import { useState, type ReactNode } from "react";
import { AlertTriangle, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/view-state";
import { openSettings } from "@/components/settings/openSettings";
import { useVault } from "@/hooks/useVault";
import { confirmNewDeviceKey, isDeviceKeyMissing } from "@/lib/deviceKey";
import { toastError } from "@/lib/errors";
import { useCredentialStore } from "@/stores/credentialStore";
import { VaultLockScreen } from "./VaultLockScreen";

/** Shows its children only while the vault is open. Locking unmounts them, with their secrets. */
export function VaultGate({ children }: { children: ReactNode }) {
  const { vaultStatus } = useVault();
  switch (vaultStatus) {
    case "unknown":
      return <LoadingState label="Opening the vault..." className="h-full" />;
    case "error":
      return <VaultProblem className="h-full" />;
    case "locked":
      return <VaultLockScreen />;
    case "unlocked":
      return (
        <div className="flex h-full flex-col">
          <VaultNotice />
          <div className="min-h-0 flex-1">{children}</div>
        </div>
      );
  }
}

/** Why the vault didn't open, and the ways out. */
export function VaultProblem({ className }: { className?: string }) {
  const error = useCredentialStore((s) => s.vaultError);
  const initVault = useCredentialStore((s) => s.initVault);
  const [busy, setBusy] = useState(false);

  if (!isDeviceKeyMissing(error)) {
    return (
      <ErrorState
        title="Couldn't open the vault"
        error={error}
        onRetry={initVault}
        className={className}
      />
    );
  }

  const startOver = async () => {
    setBusy(true);
    try {
      await confirmNewDeviceKey();
    } catch (err) {
      toastError("Couldn't make a new key", err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ErrorState
      title="The key for your saved secrets isn't on this computer"
      error="Nothing was deleted. This happens when the computer was renamed, the keychain was reset, or the credentials come from another computer. If you renamed this computer, change the name back and retry."
      onRetry={initVault}
      action={
        <Button size="sm" variant="ghost" className="h-8 text-xs" disabled={busy} onClick={startOver}>
          Continue without them
        </Button>
      }
      className={className}
    />
  );
}

function VaultNotice() {
  const unreadable = useCredentialStore((s) => s.unreadableCount);
  const passwordDropped = useCredentialStore((s) => s.passwordDropped);
  const { hasMasterPassword } = useVault();
  const [dismissed, setDismissed] = useState(false);
  if (dismissed || (!unreadable && !passwordDropped)) return null;

  return (
    <div
      role="status"
      className="flex items-start gap-2 border-b border-yellow-500/20 bg-yellow-500/5 px-6 py-2 text-xs"
    >
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-yellow-600" />
      <div className="flex-1 space-y-1">
        {unreadable > 0 && (
          <p>
            {unreadable === 1 ? "1 saved secret" : `${unreadable} saved secrets`} can't be decrypted.
            They were saved with another password or on another computer, and are kept unchanged.
            {hasMasterPassword &&
              " If you may have used another password before, lock the vault and unlock it with that one to see them."}
          </p>
        )}
        {passwordDropped && (
          <p>
            Your master password wasn't protecting any saved secrets, so it was turned off.{" "}
            <button
              type="button"
              className="underline underline-offset-2"
              onClick={() => openSettings("vault")}
            >
              Set it again
            </button>
          </p>
        )}
      </div>
      <button
        type="button"
        aria-label="Dismiss"
        onClick={() => setDismissed(true)}
        className="text-muted-foreground transition-colors hover:text-foreground"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
