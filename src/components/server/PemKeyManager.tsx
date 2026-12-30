import { useEffect, useId, useState } from "react";
import { KeyRound, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { EmptyState, ErrorState } from "@/components/ui/view-state";
import { Skeleton } from "@/components/ui/skeleton";
import { useServerStore } from "@/stores/serverStore";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { readTextFile } from "@tauri-apps/plugin-fs";
import { toast } from "sonner";
import { confirmAction } from "@/lib/confirm";
import { emitDataChanged } from "@/lib/dataEvents";
import { withDeviceKey } from "@/lib/deviceKey";
import { errorText, toastError } from "@/lib/errors";
import type { PemKeyRow } from "@/types/db";
import * as serverQueries from "@/db/queries/servers";
import dayjs from "dayjs";

export function PemKeyManager() {
  const { pemKeys, pemKeysLoaded, pemKeysError, loadPemKeys, deletePemKey } = useServerStore();
  const id = useId();
  const [importOpen, setImportOpen] = useState(false);
  const [alias, setAlias] = useState("");
  const [comment, setComment] = useState("");
  const [filePath, setFilePath] = useState("");
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState("");

  useEffect(() => {
    loadPemKeys();
  }, []);

  const openImport = () => {
    setAlias("");
    setComment("");
    setFilePath("");
    setImportError("");
    setImportOpen(true);
  };

  const handleBrowse = async () => {
    try {
      // No filter: many private keys, such as id_ed25519, have no extension
      const selected = await open({ title: "Select private key file" });
      if (!selected) return;
      setFilePath(selected);
      setImportError("");
      if (!alias) setAlias(selected.split(/[\\/]/).pop()!.replace(/(.)\.[^.]+$/, "$1"));
    } catch (err) {
      toastError("Couldn't open the file picker", err);
    }
  };

  const handleImport = async () => {
    if (importing) return;
    const name = alias.trim();
    if (!name) return setImportError("Enter a name.");
    if (!filePath) return setImportError("Choose a key file.");
    if (pemKeys.some((k) => k.alias === name)) {
      return setImportError(`A key named "${name}" already exists. Choose another name.`);
    }
    setImporting(true);
    setImportError("");
    try {
      const pemContent = await readTextFile(filePath);
      if (!pemContent.includes("PRIVATE KEY-----")) {
        throw new Error(
          "This file isn't a private key in PEM or OpenSSH format. Convert a .ppk file with PuTTYgen first.",
        );
      }
      const imported = await withDeviceKey(async () => {
        const [encryptedData, iv] = await invoke<[number[], number[]]>("encrypt_pem_key", {
          pemContent,
        });
        await serverQueries.createPemKey({
          alias: name,
          encrypted_data: encryptedData,
          iv,
          comment: comment.trim() || null,
        });
      });
      if (!imported) return;
      toast.success("PEM key imported");
      setImportOpen(false);
      emitDataChanged("servers");
      loadPemKeys();
    } catch (err) {
      setImportError(errorText(err));
    } finally {
      setImporting(false);
    }
  };

  const handleDelete = async (key: PemKeyRow) => {
    const confirmed = await confirmAction({
      title: `Delete "${key.alias}"?`,
      description:
        "Servers that use this key can't connect until you give them another one. You can't undo this.",
      confirmLabel: "Delete key",
      destructive: true,
    });
    if (confirmed) deletePemKey(key.id);
  };

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-[13px] text-muted-foreground">
          PEM keys are encrypted with a key that only this computer has.
        </p>
        <Button size="sm" variant="secondary" onClick={openImport}>
          <Upload />
          Import key
        </Button>
      </div>

      {!pemKeysLoaded ? (
        pemKeysError !== null ? (
          <ErrorState title="Couldn't load PEM keys" error={pemKeysError} onRetry={loadPemKeys} compact />
        ) : (
          <div role="status" className="view-state-delayed space-y-2">
            <span className="sr-only">Loading your keys</span>
            <Skeleton className="h-14 rounded-2xl" />
            <Skeleton className="h-14 rounded-2xl" />
          </div>
        )
      ) : pemKeys.length === 0 ? (
        <EmptyState
          icon={KeyRound}
          title="No keys yet"
          description="Import a private key once, then choose it for any server."
          compact
          className="rounded-2xl bg-well"
        />
      ) : (
        <div className="space-y-2">
          {pemKeys.map((key) => (
            <div
              key={key.id}
              className="flex items-center justify-between gap-2 rounded-2xl bg-well px-3 py-2.5"
            >
              <div className="flex min-w-0 items-center gap-3">
                <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-blue-soft text-blue-ink">
                  <KeyRound className="size-4" />
                </span>
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{key.alias}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {key.comment && <span>{key.comment}, </span>}
                    {key.comment ? "added" : "Added"} {dayjs(key.created_at).format("MMM D, YYYY")}
                  </p>
                </div>
              </div>
              <Button
                variant="ghost"
                size="icon-sm"
                className="hover:bg-danger-soft hover:text-danger-ink"
                aria-label={`Delete ${key.alias}`}
                onClick={() => handleDelete(key)}
              >
                <Trash2 />
              </Button>
            </div>
          ))}
        </div>
      )}

      {/* Import Dialog */}
      <Dialog open={importOpen} onOpenChange={(next) => !importing && setImportOpen(next)}>
        <DialogContent className="sm:max-w-md" aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>Import PEM key</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-alias`} className="text-[13px]">Name</Label>
              <Input
                id={`${id}-alias`}
                value={alias}
                onChange={(e) => setAlias(e.target.value)}
                placeholder="AWS production key"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-file`} className="text-[13px]">Key file</Label>
              <div className="flex gap-2">
                <Input
                  id={`${id}-file`}
                  value={filePath}
                  readOnly
                  placeholder="Select a private key file"
                  className="flex-1"
                />
                <Button type="button" variant="outline" onClick={handleBrowse}>
                  Browse
                </Button>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-comment`} className="text-[13px]">Comment (optional)</Label>
              <Input
                id={`${id}-comment`}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder="Notes about this key"
              />
            </div>
            {importError && (
              <p role="alert" className="rounded-xl bg-danger-soft px-3 py-2 text-[13px] break-words text-danger-ink">{importError}</p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={importing} onClick={() => setImportOpen(false)}>
              Cancel
            </Button>
            <Button onClick={handleImport} loading={importing}>
              {importing ? "Importing" : "Import key"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
