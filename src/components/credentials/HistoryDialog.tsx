import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import dayjs from "dayjs";
import { RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
import { confirmAction } from "@/lib/confirm";
import { emptyPatch, savePatch, type CredentialPatch } from "@/lib/credentialPatch";
import { decryptStored } from "@/lib/credentialSecret";
import { parseTotp } from "@/lib/credentialTotp";
import { toastError } from "@/lib/errors";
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

/** The change that puts an old value back. The present one goes to the history in turn. */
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
  const [restoring, setRestoring] = useState<string | null>(null);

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
    const confirmed = await confirmAction({
      title: `Use the earlier ${entry.field_label.toLowerCase()} again?`,
      description: `It replaces the present one in "${credential.name}". The present one goes to this list, so nothing is lost. The website itself isn't changed.`,
      confirmLabel: "Use it again",
    });
    if (!confirmed) return;
    setRestoring(entry.id);
    try {
      const stored = await readCredential(credential.id);
      if (!stored) throw new Error("The item no longer exists.");
      await savePatch(stored, credential.type as CredentialType, restorePatch(stored, entry, value));
      toast.success(`Earlier ${entry.field_label.toLowerCase()} is back`);
      onClose();
    } catch (err) {
      toastError("Couldn't put it back", err);
      setRestoring(null);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !restoring && onClose()}>
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Earlier passwords and secrets</DialogTitle>
          <DialogDescription>
            {credential.name}. The last 10 of each are kept, in case a site still wants the old one.
          </DialogDescription>
        </DialogHeader>
        <div className="-mx-2 min-h-0 flex-1 space-y-2.5 overflow-y-auto px-2">
          {error !== null ? (
            <ErrorState title="Couldn't load them" error={error} onRetry={() => setAttempt((n) => n + 1)} compact />
          ) : !entries ? (
            <LoadingState label="Decrypting" compact />
          ) : entries.length === 0 ? (
            <EmptyState
              compact
              title="Nothing yet"
              description="When you change a password here, the one before is kept in this list."
            />
          ) : (
            entries.map((entry) => (
              <SecretRow
                key={entry.id}
                label={`${entry.field_label}, until ${dayjs(entry.changed_at).format("MMM D, YYYY HH:mm")}`}
                value={entry.value}
                secret
                actions={
                  entry.value !== null &&
                  !credential.deleted_at && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Use this ${entry.field_label} again`}
                      title="Use again"
                      loading={restoring === entry.id}
                      disabled={restoring !== null}
                      onClick={() => void restore(entry, entry.value!)}
                    >
                      <RotateCcw />
                    </Button>
                  )
                }
              />
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
