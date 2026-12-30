import { useEffect, useState, type ReactNode } from "react";
import {
  History,
  ShieldAlert,
  ShieldCheck,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/view-state";
import { NoticeSlot } from "@/components/ui/notice";
import { Notice } from "@/components/settings/Notice";
import { openSettings } from "@/components/settings/openSettings";
import { useVault } from "@/hooks/useVault";
import { confirmAction } from "@/lib/confirm";
import { confirmNewDeviceKey, isDeviceKeyMissing } from "@/lib/deviceKey";
import { errorText } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useCredentialStore } from "@/stores/credentialStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { openVaultDialog } from "./credentialsView";
import { PendingChange } from "./VaultChangeResult";
import { VaultLockScreen } from "./VaultLockScreen";

/** How long the open padlock shows before the vault */
const WELCOME_MS = 600;
const UPGRADE_LATER_KEY = "vault_upgrade_later";
const NUDGE_KEY = "vault_password_nudge_hidden";

/** Shows its children only while the vault is open. Locking unmounts them, with their secrets. */
export function VaultGate({
  nudge = false,
  children,
}: {
  /** Suggest a master password to those without one */
  nudge?: boolean;
  children: ReactNode;
}) {
  const { vaultStatus } = useVault();
  const pending = useCredentialStore((s) => s.pendingChange);
  const [previous, setPrevious] = useState(vaultStatus);
  const [welcoming, setWelcoming] = useState(false);
  /** Locked just now, so the padlock closes */
  const [closing, setClosing] = useState(false);
  if (previous !== vaultStatus) {
    setPrevious(vaultStatus);
    setWelcoming(previous === "locked" && vaultStatus === "unlocked");
    setClosing(previous === "unlocked" && vaultStatus === "locked");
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
  // With the password, the vault is checked and opened in one step
  if (pending && pending.state !== "needs_password") {
    return (
      <div className="grid h-full place-items-center overflow-y-auto p-6">
        <PendingChange className="max-w-lg" />
      </div>
    );
  }
  if (vaultStatus === "locked" || welcoming)
    return <VaultLockScreen opened={welcoming} closing={closing} />;
  return (
    <div className="motion-page flex h-full flex-col">
      <VaultNotices nudge={nudge} />
      <div className="min-h-0 flex-1">{children}</div>
    </div>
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
      "The synced vault can't be opened now, and this computer knows that a newer one exists. The old copy stays closed. Check your internet connection, then try again.",
  },
};

/** Rejects when the vault didn't open. */
async function confirmDowngrade() {
  const confirmed = await confirmAction({
    title: "Did you restore an older copy yourself?",
    description:
      "Go on only if you did, on another computer. Otherwise someone else may have changed the vault on the sync server. After this, Badami accepts that vault, also without a master password or with readable names, and what you save goes there.",
    confirmLabel: "Use that vault",
    cancelLabel: "Keep it closed",
    destructive: true,
  });
  if (confirmed) await useCredentialStore.getState().acceptDowngrade();
}

/** Why the vault didn't open, and the ways out. */
export function VaultProblem({ className }: { className?: string }) {
  const error = useCredentialStore((s) => s.vaultError);
  const initVault = useCredentialStore((s) => s.initVault);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{
    title: string;
    text: string;
  } | null>(null);
  const attempt = async (title: string, action: () => Promise<unknown>) => {
    setBusy(true);
    setFailure(null);
    try {
      await action();
    } catch (err) {
      setFailure({ title, text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };
  /** What went wrong stands below the buttons */
  const frame = (state: ReactNode) => (
    <div
      className={cn(
        "flex flex-col items-center justify-center overflow-y-auto",
        className,
      )}
    >
      {state}
      <NoticeSlot className="w-full max-w-md px-6 pb-6">
        {failure && (
          <Notice tone="danger" title={failure.title}>
            {failure.text}
          </Notice>
        )}
      </NoticeSlot>
    </div>
  );
  const code = String(error);
  const text = PROBLEMS[code];

  if (text) {
    return frame(
      <ErrorState
        {...text}
        onRetry={initVault}
        action={
          <>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => openVaultDialog("backups")}
            >
              <History />
              Recovery copies
            </Button>
            {code === "VAULT_DOWNGRADED" && (
              <Button
                size="sm"
                variant="ghost"
                loading={busy}
                onClick={() =>
                  void attempt("Couldn't open that vault", confirmDowngrade)
                }
              >
                I restored it myself
              </Button>
            )}
          </>
        }
      />,
    );
  }
  if (!isDeviceKeyMissing(error)) {
    return frame(
      <ErrorState
        title="Couldn't open the vault"
        error={error}
        onRetry={initVault}
      />,
    );
  }

  return frame(
    <ErrorState
      title="The key for your saved secrets isn't on this computer"
      error="Nothing was deleted. This happens when the computer was renamed, the keychain was reset, or the credentials come from another computer. If you renamed this computer, change the name back and try again."
      onRetry={initVault}
      action={
        <Button
          size="sm"
          variant="ghost"
          loading={busy}
          onClick={() =>
            void attempt("Couldn't make a new key", confirmNewDeviceKey)
          }
        >
          {busy ? "Making a new key" : "Continue without them"}
        </Button>
      }
    />,
  );
}

interface Told {
  key: string;
  tone: "info" | "warning";
  icon: LucideIcon;
  title: string;
  text: string;
  action?: { label: string; run: () => void };
  /** Kept, so it doesn't come back. Without it, it comes back at the next start. */
  setting?: string;
}

/** What the vault has to tell, above the list. One at a time: the next one comes when this one is closed. */
function VaultNotices({ nudge }: { nudge: boolean }) {
  const {
    unreadableCount: unreadable,
    damagedCount: damaged,
    passwordDropped,
    cleanupPending,
  } = useCredentialStore();
  const { hasMasterPassword, canUpgrade } = useVault();
  const settings = useSettingsStore((s) => (s.loaded ? s.settings : null));
  const saveSetting = useSettingsStore((s) => s.saveSetting);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());

  const told: (Told | false)[] = [
    passwordDropped && {
      key: "dropped",
      tone: "warning",
      icon: TriangleAlert,
      title: "Your master password is off",
      text: "It wasn't protecting any saved secrets, so it was turned off.",
      action: { label: "Set it again", run: () => openSettings("vault") },
    },
    damaged > 0 && {
      key: "damaged",
      tone: "warning",
      icon: ShieldAlert,
      title:
        damaged === 1 ? "1 item is damaged" : `${damaged} items are damaged`,
      text: `Something other than Badami changed the stored data. ${damaged === 1 ? "It isn't" : "They aren't"} used anywhere, and nothing was overwritten.`,
      action: {
        label: "Recovery copies",
        run: () => openVaultDialog("backups"),
      },
    },
    unreadable > 0 && {
      key: "unreadable",
      tone: "warning",
      icon: TriangleAlert,
      title: `${unreadable === 1 ? "1 saved secret" : `${unreadable} saved secrets`} can't be decrypted`,
      text: `They were saved with another password or on another computer, and are kept unchanged.${
        hasMasterPassword
          ? " If you may have used another password before, lock the vault and unlock it with that one to see them."
          : ""
      }`,
    },
    cleanupPending && {
      key: "cleanup",
      tone: "warning",
      icon: TriangleAlert,
      title: "Old vault data is still on this computer",
      text: "It can include readable names, and isn't removed yet. Badami tries again at the next start.",
    },
    canUpgrade && {
      key: "upgrade",
      setting: UPGRADE_LATER_KEY,
      tone: "info",
      icon: ShieldCheck,
      title: "Names are not encrypted yet",
      text: "Your master password protects passwords and keys. Names, usernames, websites, and notes can still be read in the database.",
      action: { label: "Encrypt names", run: () => openVaultDialog("upgrade") },
    },
    nudge &&
      !hasMasterPassword && {
        key: "nudge",
        setting: NUDGE_KEY,
        tone: "info",
        icon: ShieldCheck,
        title: "Add a master password",
        text: "Badami then asks before it opens the vault, and encrypts names, usernames, and addresses too.",
        action: { label: "Set a password", run: () => openSettings("vault") },
      },
  ];
  const now = told
    .filter((t) => !!t)
    .find(
      (t) =>
        !closed.has(t.key) &&
        (!t.setting || (!!settings && settings[t.setting] !== "true")),
    );
  const close = (t: Told) => {
    if (t.setting) void saveSetting(t.setting, "true");
    else setClosed(new Set(closed).add(t.key));
  };

  return (
    // A suggestion gives way to the list in a low window. It is in Settings too.
    <NoticeSlot
      className={cn(
        "px-6 pb-3",
        now?.tone === "info" && "[@media(max-height:560px)]:hidden",
      )}
    >
      {now && (
        <Notice
          key={now.key}
          tone={now.tone}
          icon={now.icon}
          title={now.title}
          actions={
            <>
              {now.action && (
                <Button size="sm" variant="outline" onClick={now.action.run}>
                  {now.action.label}
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => close(now)}>
                {now.setting ? "Not now" : "Close"}
              </Button>
            </>
          }
        >
          {now.text}
        </Notice>
      )}
    </NoticeSlot>
  );
}
