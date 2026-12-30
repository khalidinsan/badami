import { useEffect, useState, type ReactNode } from "react";
import { motion } from "framer-motion";
import { History, ShieldCheck, TriangleAlert, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/view-state";
import { openSettings } from "@/components/settings/openSettings";
import { useVault } from "@/hooks/useVault";
import { confirmAction } from "@/lib/confirm";
import { confirmNewDeviceKey, isDeviceKeyMissing } from "@/lib/deviceKey";
import { toastError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useCredentialStore } from "@/stores/credentialStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { openVaultDialog } from "./credentialsView";
import { PendingChange } from "./VaultChangeResult";
import { VaultLockScreen } from "./VaultLockScreen";

/** How long the open padlock shows before the vault */
const WELCOME_MS = 600;
const UPGRADE_LATER_KEY = "vault_upgrade_later";

/** Shows its children only while the vault is open. Locking unmounts them, with their secrets. */
export function VaultGate({ children }: { children: ReactNode }) {
  const { vaultStatus } = useVault();
  const pending = useCredentialStore((s) => s.pendingChange);
  const [previous, setPrevious] = useState(vaultStatus);
  const [welcoming, setWelcoming] = useState(false);
  if (previous !== vaultStatus) {
    setPrevious(vaultStatus);
    setWelcoming(previous === "locked" && vaultStatus === "unlocked");
  }
  useEffect(() => {
    if (!welcoming) return;
    const timer = setTimeout(() => setWelcoming(false), WELCOME_MS);
    return () => clearTimeout(timer);
  }, [welcoming]);

  if (vaultStatus === "unknown") {
    return <LoadingState label="Opening the vault" className="h-full" />;
  }
  if (vaultStatus === "error") return <VaultProblem className="h-full" />;
  // Checking doesn't need the password
  if (pending) {
    return (
      <div className="grid h-full place-items-center overflow-y-auto p-6">
        <PendingChange className="max-w-lg" />
      </div>
    );
  }
  if (vaultStatus === "locked" || welcoming) return <VaultLockScreen opened={welcoming} />;
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.2, ease: "easeOut" }}
      className="flex h-full flex-col"
    >
      <UpgradeBanner />
      <VaultNotice />
      <div className="min-h-0 flex-1">{children}</div>
    </motion.div>
  );
}

const PROBLEMS: Record<string, { title: string; error: string }> = {
  VAULT_DOWNGRADED: {
    title: "The sync server has an older kind of vault",
    error:
      "This computer knows that your vault has a master password and encrypts names. The server now says otherwise. Badami stays closed, so nothing is saved there unprotected. This can happen when the server was reset to an old copy, or when someone changed it. A recovery copy can bring your vault back.",
  },
  VAULT_STALE_COPY: {
    title: "Only an old copy of the vault is here",
    error:
      "The synced vault can't be opened now, and this computer knows that a newer one exists. The old copy stays closed. Check your internet connection, then retry.",
  },
};

async function confirmDowngrade() {
  const confirmed = await confirmAction({
    title: "Did you restore an older copy on another computer?",
    description:
      "Go on only if you did that yourself. Otherwise someone else may have changed the vault on the sync server. After this, Badami accepts that vault, also without a master password or with readable names, and what you save goes there.",
    confirmLabel: "Yes, use that vault",
    cancelLabel: "Keep it closed",
    destructive: true,
  });
  if (!confirmed) return;
  try {
    await useCredentialStore.getState().acceptDowngrade();
  } catch (err) {
    toastError("Couldn't open that vault", err);
  }
}

/** Why the vault didn't open, and the ways out. */
export function VaultProblem({ className }: { className?: string }) {
  const error = useCredentialStore((s) => s.vaultError);
  const initVault = useCredentialStore((s) => s.initVault);
  const pending = useCredentialStore((s) => s.pendingChange);
  const [busy, setBusy] = useState(false);
  const code = String(error);
  const text = PROBLEMS[code];

  if (pending) return <PendingChange className={cn("m-6", className && "h-auto")} />;
  if (text) {
    return (
      <ErrorState
        {...text}
        onRetry={initVault}
        action={
          <>
            <Button size="sm" variant="ghost" onClick={() => openVaultDialog("backups")}>
              <History />
              Recovery copies
            </Button>
            {code === "VAULT_DOWNGRADED" && (
              <Button size="sm" variant="ghost" onClick={() => void confirmDowngrade()}>
                I restored it myself
              </Button>
            )}
          </>
        }
        className={className}
      />
    );
  }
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
        <Button size="sm" variant="ghost" loading={busy} onClick={startOver}>
          {busy ? "Making a new key" : "Continue without them"}
        </Button>
      }
      className={className}
    />
  );
}

/** For a vault from before names were encrypted, until the user upgrades it. */
function UpgradeBanner() {
  const { canUpgrade } = useVault();
  const later = useSettingsStore((s) => !s.loaded || s.settings[UPGRADE_LATER_KEY] === "true");
  const saveSetting = useSettingsStore((s) => s.saveSetting);
  if (!canUpgrade || later) return null;
  return (
    <div className="surface-card mx-6 mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 py-2 pr-2 pl-3.5 text-[13px]">
      <ShieldCheck className="size-4 shrink-0 text-blue-ink" />
      <p className="min-w-56 flex-1 text-ink-2">
        <strong className="font-semibold text-foreground">Names are not encrypted yet.</strong> Your master
        password protects passwords and keys. Names, usernames, websites, and notes can still be read in the
        database.
      </p>
      <div className="flex gap-1">
        <Button size="sm" variant="secondary" onClick={() => openVaultDialog("upgrade")}>
          Encrypt them
        </Button>
        <Button size="sm" variant="ghost" onClick={() => void saveSetting(UPGRADE_LATER_KEY, "true")}>
          Not now
        </Button>
      </div>
    </div>
  );
}

function VaultNotice() {
  const unreadable = useCredentialStore((s) => s.unreadableCount);
  const damaged = useCredentialStore((s) => s.damagedCount);
  const passwordDropped = useCredentialStore((s) => s.passwordDropped);
  const cleanupPending = useCredentialStore((s) => s.cleanupPending);
  const { hasMasterPassword } = useVault();
  const [dismissed, setDismissed] = useState(false);
  if (dismissed || (!unreadable && !damaged && !passwordDropped && !cleanupPending)) return null;

  return (
    <div
      role="status"
      className="mx-6 mb-3 flex items-start gap-2.5 rounded-2xl bg-warning-soft px-3.5 py-2.5 text-[13px] text-warning-ink"
    >
      <TriangleAlert className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 flex-1 space-y-1">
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
              className="font-semibold underline underline-offset-2"
              onClick={() => openSettings("vault")}
            >
              Set it again
            </button>
          </p>
        )}
        {damaged > 0 && (
          <p>
            {damaged === 1 ? "1 item is damaged" : `${damaged} items are damaged`}: something other than Badami
            changed the stored data. {damaged === 1 ? "It isn't" : "They aren't"} used anywhere, and nothing was
            overwritten.{" "}
            <button
              type="button"
              className="font-semibold underline underline-offset-2"
              onClick={() => openVaultDialog("backups")}
            >
              See the recovery copies
            </button>
          </p>
        )}
        {cleanupPending && (
          <p>
            Old vault data, which can include readable names, isn't removed from this computer yet. Badami tries
            again at the next start.
          </p>
        )}
      </div>
      <button
        type="button"
        aria-label="Dismiss"
        onClick={() => setDismissed(true)}
        className="grid size-6 shrink-0 place-items-center rounded-full transition-opacity hover:opacity-70"
      >
        <X className="size-3.5" />
      </button>
    </div>
  );
}
