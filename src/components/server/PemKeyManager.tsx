import { useEffect, useState } from "react";
import { AnimatePresence } from "framer-motion";
import dayjs from "dayjs";
import { KeyRound, Trash2, Upload } from "lucide-react";
import { Art } from "@/components/ui/art";
import { Button } from "@/components/ui/button";
import { ListRow } from "@/components/ui/motion";
import { Notice } from "@/components/ui/notice";
import { Plate } from "@/components/ui/plate";
import { Skeleton } from "@/components/ui/skeleton";
import { Tip } from "@/components/ui/tooltip";
import { confirmAction } from "@/lib/confirm";
import { explainRefusal } from "@/lib/serverErrors";
import { cn } from "@/lib/utils";
import { useServerStore } from "@/stores/serverStore";
import type { PemKeyRow } from "@/types/db";
import { ImportKeyDialog } from "./ImportKeyDialog";

/** The private keys of servers, in Settings. */
export function PemKeyManager() {
  const { pemKeys, pemKeysLoaded, pemKeysError, loadPemKeys, deletePemKey } = useServerStore();
  const [importing, setImporting] = useState(false);
  const [added, setAdded] = useState<string | null>(null);

  useEffect(() => {
    void loadPemKeys();
  }, [loadPemKeys]);

  const remove = (key: PemKeyRow) =>
    void confirmAction({
      title: `Delete ${key.alias}?`,
      description: "Servers that use this key can't connect until you give them another one. You can't undo this.",
      icon: KeyRound,
      confirmLabel: "Delete key",
      destructive: true,
      run: () => deletePemKey(key.id),
      runningLabel: "Deleting",
      failedTitle: "Couldn't delete the key",
    });

  const importButton = (
    <Button size="sm" variant="secondary" onClick={() => setImporting(true)}>
      <Upload />
      Import key
    </Button>
  );
  const empty = pemKeysLoaded && pemKeys.length === 0;
  const refusal = pemKeysError !== null ? explainRefusal(pemKeysError) : null;

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-[13px] text-muted-foreground">Encrypted with a key that only this computer has.</p>
        {!empty && importButton}
      </div>

      {refusal && (
        <Notice
          title="Couldn't load your keys"
          raw={refusal.raw}
          className="mb-2"
          action={
            <Button size="sm" variant="ghost" className="text-blue-ink" onClick={() => void loadPemKeys()}>
              Try again
            </Button>
          }
        >
          {refusal.text}
        </Notice>
      )}
      {!pemKeysLoaded && !refusal && (
        <div role="status" className="view-state-delayed space-y-2">
          <span className="sr-only">Loading your keys</span>
          <Skeleton className="h-14 rounded-2xl" />
          <Skeleton className="h-14 rounded-2xl opacity-60" />
        </div>
      )}
      {empty && (
        <div className="flex flex-col items-center gap-2 rounded-2xl bg-well px-6 py-6 text-center">
          <Art name="vault" className="size-24" />
          <p className="font-display text-[17px] font-semibold">No keys yet</p>
          <p className="mb-1 text-[13px] text-ink-2">Import a private key once, then choose it for any server.</p>
          {importButton}
        </div>
      )}
      <AnimatePresence initial={false}>
        {pemKeys.map((key) => (
          <ListRow key={key.id}>
            <div
              className={cn(
                "mb-2 flex items-center justify-between gap-2 rounded-2xl bg-well px-3 py-2.5",
                key.id === added && "motion-glow",
              )}
            >
              <div className="flex min-w-0 items-center gap-3">
                <Plate icon={KeyRound} />
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{key.alias}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {key.comment && <span>{key.comment}, </span>}
                    {key.comment ? "added" : "Added"} {dayjs(key.created_at).format("MMM D, YYYY")}
                  </p>
                </div>
              </div>
              <Tip label="Delete key">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="hover:bg-danger-soft hover:text-danger-ink"
                  aria-label={`Delete ${key.alias}`}
                  onClick={() => remove(key)}
                >
                  <Trash2 />
                </Button>
              </Tip>
            </div>
          </ListRow>
        ))}
      </AnimatePresence>

      {importing && <ImportKeyDialog onClose={() => setImporting(false)} onImported={setAdded} />}
    </div>
  );
}
