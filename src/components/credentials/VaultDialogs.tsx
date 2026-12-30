import { useEffect, useState } from "react";
import { AnimatePresence } from "framer-motion";
import { invoke } from "@tauri-apps/api/core";
import dayjs from "dayjs";
import {
  Check,
  Database,
  History,
  Info,
  KeyRound,
  RotateCcw,
  Trash2,
  TriangleAlert,
  X,
  type LucideIcon,
} from "lucide-react";
import { Notice } from "@/components/settings/Notice";
import { AppTile } from "@/components/ui/app-tile";
import { Button } from "@/components/ui/button";
import { StepList, type StepState } from "@/components/ui/connection-panel";
import { Dialog, DialogBody, DialogContent, DialogFoot, DialogForm, DialogHead } from "@/components/ui/dialog";
import { Field, PasswordInput } from "@/components/ui/field";
import { ListRow, StepSlide } from "@/components/ui/motion";
import { Plate } from "@/components/ui/plate";
import { Tip } from "@/components/ui/tooltip";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
import { vaultErrorText } from "@/hooks/useVault";
import { confirmAction } from "@/lib/confirm";
import { isDeviceKeyMissing } from "@/lib/deviceKey";
import { cn } from "@/lib/utils";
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
  const [password, setPassword] = useState("");
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [ended, setEnded] = useState<VaultChange | null>(null);
  const isDone = ended?.state === "verified";

  const run = async () => {
    if (busy) return;
    if (!password) return setMissing(true);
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

  const isAsking = !busy && (!ended || ended.state === "rejected");
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && close()}>
      <DialogContent size="lg" stay showCloseButton={!busy}>
        <DialogForm onSubmit={() => isAsking && void run()}>
          <DialogHead
            lead={<AppTile name="credentials" className="size-10" />}
            title={busy ? "Encrypting names and addresses" : "Encrypt names and addresses too"}
            description={
              busy
                ? "The steps that run now."
                : isDone
                  ? "Names, usernames, websites, notes, and tags are encrypted now."
                  : "Until now your master password only protects the secrets themselves."
            }
          />
          <DialogBody className="space-y-3.5">
            {busy ? (
              <Progress />
            ) : ended && ended.state !== "rejected" ? (
              <ChangeResult change={ended} onChecked={setEnded} />
            ) : (
              <>
                <Facts
                  facts={[
                    [
                      Check,
                      "success",
                      "Names, usernames, websites, notes, and tags get encrypted. Every value is tied to its item.",
                    ],
                    [
                      Info,
                      "blue",
                      "Labels of your own fields, names of environment variables, item types, projects, and dates stay readable.",
                    ],
                    [
                      Check,
                      "success",
                      "First Badami makes a recovery copy of the whole vault on this computer, and tests it.",
                    ],
                    [
                      Info,
                      "blue",
                      "Item names are taken out of old notifications and of saved steps in AI chats. Touch ID is turned off, and you can turn it on again.",
                    ],
                    [
                      TriangleAlert,
                      "warning",
                      "Answers in AI chats stay, and can name items. So do older versions that your sync server or backups of this computer keep.",
                    ],
                  ]}
                />
                <Notice tone="warning" title="Update Badami on your other computers first">
                  Badami 1.20.0 and older can't open the vault afterwards.
                </Notice>
                <Field label="Your master password" error={missing && "Enter your master password"}>
                  {(c) => (
                    <PasswordInput
                      {...c}
                      autoFocus
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        setMissing(false);
                        setError("");
                      }}
                    />
                  )}
                </Field>
                {ended && <ChangeResult change={ended} />}
                {error && (
                  <Notice tone="danger" title="Nothing was changed">
                    {error}
                  </Notice>
                )}
              </>
            )}
          </DialogBody>
          <DialogFoot>
            {isAsking ? (
              <>
                <Button type="button" variant="ghost" onClick={close}>
                  Not now
                </Button>
                <Button type="submit">Encrypt names</Button>
              </>
            ) : (
              <Button type="button" variant={isDone ? "default" : "ghost"} disabled={busy} onClick={close}>
                {isDone ? "Done" : "Close"}
              </Button>
            )}
          </DialogFoot>
        </DialogForm>
      </DialogContent>
    </Dialog>
  );
}

/** What will happen, one line each. Every one matters, so none is folded away. */
function Facts({ facts }: { facts: [icon: LucideIcon, tone: keyof typeof INK, text: string][] }) {
  return (
    <ul className="space-y-2.5 text-[13px] leading-[18px] text-ink-2">
      {facts.map(([Icon, tone, text]) => (
        <li key={text} className="flex gap-2.5">
          <Icon aria-hidden className={cn("size-4 shrink-0 translate-y-px", INK[tone])} />
          <span>{text}</span>
        </li>
      ))}
    </ul>
  );
}

const INK = {
  success: "text-success-ink",
  blue: "text-blue-ink",
  warning: "text-warning-ink",
  danger: "text-danger-ink",
};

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

  /** Asks, and stays open with the reason when it didn't work */
  const remove = async (question: { title: string; description: string; confirmLabel: string }, action: () => Promise<unknown>) => {
    const done = await confirmAction({
      ...question,
      cancelLabel: "Keep it",
      destructive: true,
      run: async () => void (await action()),
      runningLabel: "Deleting",
      failedTitle: "Couldn't delete it",
    });
    if (done) reload();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && close()}>
      <DialogContent size="lg" stay={!!restoring} showCloseButton={!busy}>
        <StepSlide step={restoring ? 1 : 0} className="flex min-h-0 flex-col">
          {restoring ? (
            <RestoreForm
              backup={restoring}
              onBusy={setBusy}
              onBack={() => {
                setRestoring(null);
                reload();
              }}
            />
          ) : (
            <>
              <DialogHead
                lead={History}
                title="Recovery copies"
                description="The whole vault with its links, encrypted, on this computer only. Badami never deletes one by itself."
              />
              <DialogBody className="space-y-2.5">
                {error !== null ? (
                  <ErrorState title="Couldn't read the copies" error={error} onRetry={reload} compact />
                ) : !lists ? (
                  <LoadingState label="Looking for copies" compact />
                ) : (
                  <>
                    {lists.backups.length === 0 && (
                      <EmptyState
                        icon={History}
                        title="No copies yet"
                        description="Badami makes one before it encrypts names, changes the master password, or restores a copy."
                      />
                    )}
                    <ul>
                      <AnimatePresence initial={false}>
                        {lists.backups.map((backup) => (
                          <ListRow key={backup.id}>
                            <li className="mb-2.5 flex flex-wrap items-center gap-2 rounded-2xl bg-well py-2.5 pr-2 pl-3.5">
                              <div className="min-w-52 flex-1">
                                <p className="text-sm font-medium">{momentOf(backup)}</p>
                                <p className="text-xs text-muted-foreground">
                                  {MADE_BEFORE[backup.reason]}. {backup.items} {backup.items === 1 ? "item" : "items"},{" "}
                                  {formatBytes(backup.size)}
                                </p>
                                <p className="text-xs text-muted-foreground">{passwordOf(backup)}</p>
                              </div>
                              <Button size="sm" variant="secondary" onClick={() => setRestoring(backup)}>
                                Restore
                              </Button>
                              <Tip label="Delete">
                                <Button
                                  size="icon-sm"
                                  variant="ghost"
                                  className="hover:text-danger-ink"
                                  aria-label={`Delete the copy of ${momentOf(backup)}`}
                                  onClick={() =>
                                    void remove(
                                      {
                                        title: "Delete this recovery copy?",
                                        description: `Your vault stays as it is. You can't go back to ${momentOf(backup)} any more.`,
                                        confirmLabel: "Delete copy",
                                      },
                                      () => invoke("vault_backup_delete", { id: backup.id }),
                                    )
                                  }
                                >
                                  <Trash2 />
                                </Button>
                              </Tip>
                            </li>
                          </ListRow>
                        ))}
                      </AnimatePresence>
                    </ul>
                    {lists.old.length > 0 && (
                      <Notice
                        tone="warning"
                        icon={Database}
                        title={`${lists.old.length === 1 ? "1 old database file" : `${lists.old.length} old database files`} with a vault`}
                        actions={
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              void remove(
                                {
                                  title: "Delete the old database files?",
                                  description: `They were made when sync was turned off, ${lists.old.map((c) => dayjs(c.created_at).format("MMM D, YYYY")).join(", ")}. They also hold the tasks and projects of that time. Badami doesn't use them.`,
                                  confirmLabel: lists.old.length === 1 ? "Delete file" : "Delete files",
                                },
                                () => invoke("vault_old_copies_delete", { ids: lists.old.map((c) => c.id) }),
                              )
                            }
                          >
                            <Trash2 />
                            {lists.old.length === 1 ? "Delete file" : "Delete files"}
                          </Button>
                        }
                      >
                        Names in {lists.old.length === 1 ? "it" : "them"} can be read, and{" "}
                        {lists.old.length === 1 ? "it" : "they"} may open without your current master password.
                      </Notice>
                    )}
                  </>
                )}
              </DialogBody>
              <DialogFoot>
                <Button variant="ghost" onClick={close}>
                  Close
                </Button>
              </DialogFoot>
            </>
          )}
        </StepSlide>
      </DialogContent>
    </Dialog>
  );
}

const momentOf = (backup: VaultBackup) => dayjs(backup.created_at).format("MMM D, YYYY, HH:mm");

function passwordOf(backup: VaultBackup): string {
  const text = passwordOfFile(backup);
  return backup.is_unopened
    ? `${text}. It was made while a change wasn't checked, so the vault in it may need a different master password.`
    : text;
}

function passwordOfFile({ opens_with, password_hint }: VaultBackup): string {
  if (opens_with === "current") return "Opens with your current master password";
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
  const [isEmpty, setIsEmpty] = useState(false);

  const missing = ended?.state === "incomplete" ? ended.missing : [];

  const run = async () => {
    if (busy) return;
    if (!password) return setIsEmpty(true);
    setBusy(true);
    onBusy(true);
    setError("");
    setEnded(null);
    try {
      const change = await restoreVault(backup.id, password, missing).catch(async (err) => {
        if (!isDeviceKeyMissing(err)) throw err;
        const confirmed = await confirmAction({
          title: "Make a new key for this computer?",
          description:
            "The key that this computer used for saved SSH keys is gone from its keychain. With a new one, the SSH keys in this copy work again. Ones that aren't in the copy can't be read any more.",
          icon: KeyRound,
          confirmLabel: "Make a new key and restore",
        });
        return confirmed ? restoreVault(backup.id, password, missing, true) : null;
      });
      if (!change) return;
      setEnded(change);
      // Kept for the second try, after the question
      if (change.state !== "incomplete") setPassword("");
    } catch (err) {
      setError(vaultErrorText(err));
    } finally {
      setBusy(false);
      onBusy(false);
    }
  };

  const isAsking = !busy && (!ended || ended.state === "rejected" || ended.state === "incomplete");
  return (
    <DialogForm onSubmit={() => isAsking && void run()}>
      <DialogHead
        lead={<Plate icon={History} size="md" tone="danger" />}
        title={busy ? "Restoring the copy" : `Restore the copy of ${dayjs(backup.created_at).format("MMMM D")}?`}
        description={`${MADE_BEFORE[backup.reason]}, ${momentOf(backup)}. It replaces the vault you have now.`}
      />
      <DialogBody className="space-y-3.5">
        {busy ? (
          <Progress />
        ) : !isAsking ? (
          <ChangeResult change={ended!} onChecked={setEnded} />
        ) : (
          <>
            <Facts
              facts={[
                [
                  RotateCcw,
                  "blue",
                  `Your vault becomes exactly what it was then: ${backup.items} ${backup.items === 1 ? "item" : "items"}, with their earlier passwords.`,
                ],
                [
                  X,
                  "danger",
                  "What you added or changed since leaves the vault. Before that, Badami makes a copy of the vault you have now. It opens with the password you type here.",
                ],
                [
                  Check,
                  "success",
                  "Servers, databases, and API requests get their links to the same items back. Ones deleted since come back too.",
                ],
                [
                  KeyRound,
                  "warning",
                  "The master password of the copy is your master password again. Touch ID is turned off.",
                ],
                ...(backup.reason === "upgrade"
                  ? [
                      [TriangleAlert, "warning", "Names and addresses are readable in the database again."] as [
                        LucideIcon,
                        "warning",
                        string,
                      ],
                    ]
                  : []),
              ]}
            />
            <Field
              label="Master password of the copy"
              hint={passwordOf(backup)}
              error={isEmpty && "Enter the master password of the copy"}
            >
              {(c) => (
                <PasswordInput
                  {...c}
                  autoFocus
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    setIsEmpty(false);
                    setError("");
                  }}
                />
              )}
            </Field>
            {ended && <ChangeResult change={ended} />}
            {error && (
              <Notice tone="danger" title="Nothing was changed">
                {error}
              </Notice>
            )}
          </>
        )}
      </DialogBody>
      <DialogFoot>
        {isAsking ? (
          <>
            <Button type="button" variant="ghost" onClick={onBack}>
              Back
            </Button>
            <Button type="submit" variant="danger">
              {missing.length > 0 ? "Restore without them" : "Restore copy"}
            </Button>
          </>
        ) : (
          <Button type="button" variant={ended?.state === "verified" ? "default" : "ghost"} disabled={busy} onClick={close}>
            {ended?.state === "verified" ? "Done" : "Close"}
          </Button>
        )}
      </DialogFoot>
    </DialogForm>
  );
}
