import { useVault, vaultErrorText } from "@/hooks/useVault";
import { useCredentialStore } from "@/stores/credentialStore";
import { UnlockFields } from "./UnlockFields";

/** Opens the vault of the app, with Touch ID when it is on, or the master password. */
export function UnlockForm({ startWithTouchId, disabled }: { startWithTouchId?: boolean; disabled?: boolean }) {
  const { vaultConfig, touchIdReady } = useVault();
  const { unlockVault, unlockWithTouchId } = useCredentialStore.getState();
  return (
    <UnlockFields
      hint={vaultConfig?.password_hint}
      touchId={touchIdReady}
      startWithTouchId={startWithTouchId}
      disabled={disabled}
      unlock={unlockVault}
      unlockWithTouchId={unlockWithTouchId}
      describe={vaultErrorText}
    />
  );
}
