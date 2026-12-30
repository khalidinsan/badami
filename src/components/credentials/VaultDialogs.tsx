import { useEffect, useId, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import dayjs from "dayjs";
import { History, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Notice } from "@/components/settings/Notice";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { StepList, type StepState } from "@/components/ui/connection-panel";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
import { vaultErrorText } from "@/hooks/useVault";
import { confirmAction } from "@/lib/confirm";
import { toastError } from "@/lib/errors";
import { formatBytes } from "@/types/api";
import { useCredentialStore, type VaultBackup, type VaultChange, type VaultProgress } from "@/stores/credentialStore";
import { useSyncStore } from "@/stores/syncStore";
import { useVaultDialog } from "./credentialsView";
import { ChangeResult } from "./VaultChangeResult";

const close = () => useVaultDialog.setState({ open: null });

/** Mount once, in the main window. */
export function VaultDialogs() {
  const open = useVaultDialog((s) => s.open);
  if (open === "upgrade") return <UpgradeDialog />;
  if (open === "backups") return <BackupsDialog />;
  return null;
}

/** An older version can't open the vault any more, and couldn't write into it safely. */
export function OtherComputers({
  synced,
  checked,
  onChange,
  disabled,
}: {
  synced: boolean;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  const id = useId();
  if (!synced) return null;
  return (
    <div className="space-y-2.5 rounded-2xl bg-warning-soft px-3.5 py-3 text-[13px] text-warning-ink">
      <p>
        <strong className="font-semibold">Update Badami on your other computers first.</strong> Version 1.20.0
        and older says "Wrong password" for this vault afterwards, and can't change it.
      </p>
      <div className="flex items-center gap-2">
        <Checkbox id={id} checked={checked} disabled={disabled} onCheckedChange={(on) => onChange(on === true)} />
        <Label htmlFor={id} className="text-[13px] font-normal">
          All my computers have this version
        </Label>
      </div>
    </div>
  );
}

const STEPS: { step: VaultProgress["step"]; label: string }[] = [
  { step: "pull", label: "Get the newest vault" },
  { step: "copy", label: "Make a recovery copy on this computer, and test it" },
  { step: "convert", label: "Change everything in one go" },
  { step: "verify", label: "Read it back and check every value" },
];

/** Only what the backend says it does now */
function Progress() {
  const progress = useCredentialStore((s) => s.progress);
  const synced = useSyncStore((s) => s.enabled);
  const steps = synced ? STEPS : STEPS.filter((s) => s.step !== "pull");
  const now = progress ? steps.findIndex((s) => s.step === progress.step) : -1;
  return (
    <div role="status" className="space-y-2">
      <StepList
        steps={steps.map(({ label }, i) => ({
          label,
          state: (i < now ? "done" : i === now ? "active" : "waiting") satisfies StepState,
        }))}
      />
      <p className="text-xs text-muted-foreground">
        {progress && progress.attempt > 1
          ? `The vault changed on another computer meanwhile, so this is try ${progress.attempt} of 3.`
          : "Leave Badami open until this ends."}
      </p>
    </div>
  );
}

function UpgradeDialog() {
  const upgradeVault = useCredentialStore((s) => s.upgradeVault);
  const synced = useSyncStore((s) => s.enabled);
  const id = useId();
  const [password, setPassword] = useState("");
  const [othersReady, setOthersReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [ended, setEnded] = useState<VaultChange | null>(null);
  const isDone = ended?.state === "verified";

  const run = async () => {
    if (busy || !password) return;
    setBusy(true);
    setError("");
    setEnded(null);
    try {
      setEnded(await upgradeVault(password));
      setPassword("");
    } catch (err) {
      setError(vaultErrorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && close()}>
      <DialogContent
        showCloseButton={!busy}
        className="max-h-[90vh] overflow-y-auto sm:max-w-lg"
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>Encrypt names and addresses too</DialogTitle>
          <DialogDescription>
            {isDone
              ? "Names, usernames, websites, notes, and tags are encrypted now."
              : "Until now your master password only protects the secrets themselves."}
          </DialogDescription>
        </DialogHeader>

        {busy ? (
          <Progress />
        ) : ended && ended.state !== "rejected" ? (
          <>
            <ChangeResult change={ended} onChecked={setEnded} />
            <DialogFooter>
              <Button variant={isDone ? "default" : "ghost"} onClick={close}>
                {isDone ? "Done" : "Close"}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <form
            className="space-y-3.5"
            onSubmit={(e) => {
              e.preventDefault();
              void run();
            }}
          >
            <ul className="list-disc space-y-1.5 pl-5 text-[13px] text-ink-2">
              <li>Names, usernames, websites, notes, and tags get encrypted. Every value is tied to its item.</li>
              <li>First Badami makes a recovery copy of the whole vault on this computer, and tests it.</li>
              <li>Item names are taken out of old notifications and of saved steps in AI chats. Touch ID is turned off, and you can turn it on again.</li>
              <li>
                Answers in AI chats stay, and can name items. So do older versions that your sync server or
                backups of this computer keep.
              </li>
            </ul>
            <OtherComputers synced={synced} checked={othersReady} onChange={setOthersReady} />
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-password`} className="text-xs">
                Your master password
              </Label>
              <Input
                id={`${id}-password`}
                type="password"
                autoComplete="off"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  setError("");
                }}
              />
            </div>
            {ended && <ChangeResult change={ended} />}
            {error && (
              <Notice tone="danger" title="Nothing was changed">
                {error}
              </Notice>
            )}
            <DialogFooter className="items-center">
              {synced && !othersReady && (
                <p className="mr-auto text-xs text-muted-foreground">Tick the box about your other computers.</p>
              )}
              <Button type="button" variant="ghost" onClick={close}>
                Not now
              </Button>
              <Button type="submit" disabled={!password || (synced && !othersReady)}>
                Encrypt them
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

const MADE_BEFORE: Record<VaultBackup["reason"], string> = {
  upgrade: "Before names were encrypted",
  password: "Before the master password changed",
  restore: "Before another copy was restored",
};

interface OldCopy {
  id: string;
  created_at: string;
  size: number;
}

function BackupsDialog() {
  const [lists, setLists] = useState<{ backups: VaultBackup[]; old: OldCopy[] } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const [restoring, setRestoring] = useState<VaultBackup | null>(null);
  const [busy, setBusy] = useState(false);
  const reload = () => setAttempt((n) => n + 1);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    Promise.all([invoke<VaultBackup[]>("vault_backups"), invoke<OldCopy[]>("vault_old_copies")]).then(
      ([backups, old]) => {
        if (!cancelled) setLists({ backups, old });
      },
      (err) => {
        if (!cancelled) setError(err);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const remove = async (title: string, description: string, action: () => Promise<unknown>) => {
    const confirmed = await confirmAction({ title, description, confirmLabel: "Delete", cancelLabel: "Keep", destructive: true });
    if (!confirmed) return;
    try {
      await action();
      toast.success("Deleted");
    } catch (err) {
      toastError("Couldn't delete it", err);
    }
    reload();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && close()}>
      <DialogContent
        showCloseButton={!busy}
        className="flex max-h-[90vh] flex-col overflow-y-auto sm:max-w-xl"
        onInteractOutside={(e) => restoring && e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{restoring ? "Restore this copy?" : "Recovery copies"}</DialogTitle>
          <DialogDescription>
            {restoring
              ? `${MADE_BEFORE[restoring.reason]}, ${dayjs(restoring.created_at).format("MMM D, YYYY HH:mm")}`
              : "The whole vault with its links, encrypted, on this computer only. Badami never deletes one by itself."}
          </DialogDescription>
        </DialogHeader>
        {restoring ? (
          <RestoreForm
            backup={restoring}
            onBusy={setBusy}
            onBack={() => {
              setRestoring(null);
              reload();
            }}
          />
        ) : error !== null ? (
          <ErrorState title="Couldn't read the copies" error={error} onRetry={reload} compact />
        ) : !lists ? (
          <LoadingState label="Looking for copies" compact />
        ) : (
          <>
            {lists.backups.length === 0 ? (
              <EmptyState
                compact
                icon={History}
                title="No copies yet"
                description="Badami makes one before it encrypts names, changes the master password, or restores a copy."
              />
            ) : (
              <ul className="space-y-2">
                {lists.backups.map((backup) => (
                  <li key={backup.id} className="flex flex-wrap items-center gap-2 rounded-2xl bg-well py-2.5 pr-2 pl-3.5">
                    <div className="min-w-52 flex-1">
                      <p className="text-sm font-medium">{dayjs(backup.created_at).format("MMM D, YYYY HH:mm")}</p>
                      <p className="text-xs text-muted-foreground">
                        {MADE_BEFORE[backup.reason]}. {backup.items} {backup.items === 1 ? "item" : "items"},{" "}
                        {formatBytes(backup.size)}
                      </p>
                      <p className="text-xs text-muted-foreground">{passwordOf(backup)}</p>
                    </div>
                    <Button size="sm" variant="secondary" onClick={() => setRestoring(backup)}>
                      Restore
                    </Button>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      className="hover:text-danger-ink"
                      aria-label={`Delete the copy of ${dayjs(backup.created_at).format("MMM D, YYYY HH:mm")}`}
                      title="Delete"
                      onClick={() =>
                        void remove(
                          "Delete this recovery copy?",
                          "Your vault stays as it is. You can't go back to this moment any more.",
                          () => invoke("vault_backup_delete", { id: backup.id }),
                        )
                      }
                    >
                      <Trash2 />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            {lists.old.length > 0 && (
              <Notice
                tone="warning"
                title={`${lists.old.length === 1 ? "1 old database file" : `${lists.old.length} old database files`} with a vault`}
                actions={
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      void remove(
                        "Delete the old database files?",
                        `They were made when sync was turned off, ${lists.old.map((c) => dayjs(c.created_at).format("MMM D, YYYY")).join(", ")}. They also hold the tasks and projects of that time. Badami doesn't use them.`,
                        () => invoke("vault_old_copies_delete", { ids: lists.old.map((c) => c.id) }),
                      )
                    }
                  >
                    <Trash2 />
                    Delete {lists.old.length === 1 ? "it" : "them"}
                  </Button>
                }
              >
                Names in {lists.old.length === 1 ? "it" : "them"} can be read, and {lists.old.length === 1 ? "it" : "they"}{" "}
                may open without your present master password.
              </Notice>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function passwordOf({ opens_with, password_hint }: VaultBackup): string {
  if (opens_with === "current") return "Opens with your present master password";
  const which = opens_with === "older" ? "an earlier master password" : "the master password of that day";
  return `Opens with ${which}${password_hint ? `. Hint: ${password_hint}` : ""}`;
}

function RestoreForm({
  backup,
  onBusy,
  onBack,
}: {
  backup: VaultBackup;
  onBusy: (busy: boolean) => void;
  onBack: () => void;
}) {
  const restoreVault = useCredentialStore((s) => s.restoreVault);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [ended, setEnded] = useState<VaultChange | null>(null);
  const id = useId();

  const run = async () => {
    if (busy || !password) return;
    setBusy(true);
    onBusy(true);
    setError("");
    setEnded(null);
    try {
      setEnded(await restoreVault(backup.id, password));
      setPassword("");
    } catch (err) {
      setError(vaultErrorText(err));
    } finally {
      setBusy(false);
      onBusy(false);
    }
  };

  if (busy) return <Progress />;
  if (ended && ended.state !== "rejected") {
    return (
      <>
        <ChangeResult change={ended} onChecked={setEnded} />
        <Button className="self-end" onClick={close}>
          {ended.state === "verified" ? "Done" : "Close"}
        </Button>
      </>
    );
  }
  return (
    <form
      className="space-y-3.5"
      onSubmit={(e) => {
        e.preventDefault();
        void run();
      }}
    >
      <ul className="list-disc space-y-1.5 pl-5 text-[13px] text-ink-2">
        <li>
          Your vault becomes exactly what it was then: {backup.items} {backup.items === 1 ? "item" : "items"}, with
          their earlier passwords.
        </li>
        <li>What you added or changed since leaves the vault. Before that, Badami makes a copy of the present vault. It opens with the password you type here.</li>
        <li>Servers, databases, and API requests get their links to the same items back. Ones deleted since come back too.</li>
        <li>The master password of the copy is your master password again. Touch ID is turned off.</li>
        {backup.reason === "upgrade" && <li>Names and addresses are readable in the database again.</li>}
      </ul>
      <div className="space-y-1.5">
        <Label htmlFor={id} className="text-xs">
          Master password of the copy
        </Label>
        <Input
          id={id}
          type="password"
          autoComplete="off"
          autoFocus
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
            setError("");
          }}
        />
        <p className="text-xs text-muted-foreground">{passwordOf(backup)}</p>
      </div>
      {ended && <ChangeResult change={ended} />}
      {error && (
        <Notice tone="danger" title="Nothing was changed">
          {error}
        </Notice>
      )}
      <DialogFooter className="items-center">
        <Badge variant="warning" className="mr-auto">
          Replaces the present vault
        </Badge>
        <Button type="button" variant="ghost" onClick={onBack}>
          Back
        </Button>
        <Button type="submit" variant="destructive" disabled={!password}>
          Restore
        </Button>
      </DialogFooter>
    </form>
  );
}
