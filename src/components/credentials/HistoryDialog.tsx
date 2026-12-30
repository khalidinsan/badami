import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import dayjs from "dayjs";
import { History, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFoot, DialogHead } from "@/components/ui/dialog";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
import { confirmAction } from "@/lib/confirm";
import { emptyPatch, savePatch, type CredentialPatch } from "@/lib/credentialPatch";
import { decryptStored } from "@/lib/credentialSecret";
import { fieldLabel } from "@/lib/credentialTypes";
import { parseTotp } from "@/lib/credentialTotp";
import { readCredential, type StoredCredential } from "@/lib/vaultItems";
import type { CredentialType } from "@/types/credential";
import type { CredentialRow } from "@/types/db";
import { SecretRow } from "./SecretRow";

interface HistoryRow {
  id: string;
  /** A field key, `env:` and the name of a variable, or `totp` */
  field_key: string;
  field_label: string;
  secret: string | null;
  changed_at: string;
}

interface Entry extends HistoryRow {
  value: string | null;
}

/** The change that puts an old value back. The one in use goes to the history in turn. */
export function restorePatch(stored: StoredCredential, entry: Pick<Entry, "field_key" | "field_label">, value: string): CredentialPatch {
  const patch = emptyPatch();
  const { field_key: key, field_label: label } = entry;
  if (key === "totp") {
    patch.totp = parseTotp(value, {
      digits: stored.totp?.digits ?? undefined,
      period: stored.totp?.period_seconds ?? undefined,
      algorithm: stored.totp?.algorithm ?? undefined,
    });
  } else if (key.startsWith("env:")) {
    const name = key.slice(4);
    const id = stored.envVars.find((v) => v.var_key === name)?.id ?? crypto.randomUUID();
    patch.envVars.set(id, { key: name, value });
  } else {
    patch.fields.set(key, { label, sensitive: true, value });
  }
  return patch;
}

export function HistoryDialog({
  credential,
  onClose,
}: {
  credential: CredentialRow;
  onClose: () => void;
}) {
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    invoke<HistoryRow[]>("credential_history", { id: credential.id })
      .then((rows) =>
        Promise.all(rows.map(async (r) => ({ ...r, value: await decryptStored(r.secret) }))),
      )
      .then(
        (loaded) => {
          if (!cancelled) setEntries(loaded);
        },
        (err) => {
          if (!cancelled) setError(err);
        },
      );
    return () => {
      cancelled = true;
    };
  }, [credential, attempt]);

  const restore = async (entry: Entry, value: string) => {
    const what = entry.field_label.toLowerCase();
    const done = await confirmAction({
      title: `Use the earlier ${what} again?`,
      description: `It takes the place of the one in “${credential.name}”, which goes to this list. The website itself doesn't change.`,
      icon: RotateCcw,
      confirmLabel: "Use it again",
      run: async () => {
        const stored = await readCredential(credential.id);
        if (!stored) throw new Error("The item no longer exists.");
        await savePatch(stored, credential.type as CredentialType, restorePatch(stored, entry, value));
      },
      runningLabel: "Encrypting and saving",
      failedTitle: "Couldn't put it back",
    });
    if (!done) return;
    toast.success(`The earlier ${what} is back`);
    onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="lg">
        <DialogHead
          lead={History}
          title="Earlier passwords"
          description={`Of “${credential.name}”. The last 10 are kept, in case a site wants the old one.`}
        />
        <DialogBody>
          {error !== null ? (
            <ErrorState title="Couldn't load them" error={error} onRetry={() => setAttempt((n) => n + 1)} compact />
          ) : !entries ? (
            <LoadingState label="Decrypting" compact />
          ) : entries.length === 0 ? (
            <EmptyState
              icon={History}
              title="No earlier passwords yet"
              description="When you change a password, the one before is kept here."
            />
          ) : (
            <div className="space-y-2.5">
              {entries.map((entry) => (
                <SecretRow
                  key={entry.id}
                  label={`${fieldLabel(credential.type as CredentialType, entry.field_key, entry.field_label)}, until ${dayjs(entry.changed_at).format("MMMM D, HH:mm")}`}
                  of={credential.name}
                  value={entry.value}
                  secret
                  actions={
                    entry.value !== null &&
                    !credential.deleted_at && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={`Use this ${entry.field_label} again`}
                        onClick={() => void restore(entry, entry.value!)}
                      >
                        <RotateCcw />
                        Use again
                      </Button>
                    )
                  }
                />
              ))}
            </div>
          )}
        </DialogBody>
        <DialogFoot>
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
        </DialogFoot>
      </DialogContent>
    </Dialog>
  );
}
