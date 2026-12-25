import { useEffect, useId, useState } from "react";
import {
  KeyRound,
  Trash2,
  Upload,
  Shield,
} from "lucide-react";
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
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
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
      <div className="mb-3 flex items-center justify-between">
        <p className="text-xs text-muted-foreground">
          PEM keys are encrypted with a key that only this computer has.
        </p>
        <Button
          size="sm"
          variant="outline"
          className="h-7 gap-1.5 text-xs"
          onClick={openImport}
        >
          <Upload className="h-3 w-3" />
          Import key
        </Button>
      </div>

      {!pemKeysLoaded ? (
        pemKeysError !== null ? (
          <ErrorState title="Couldn't load PEM keys" error={pemKeysError} onRetry={loadPemKeys} compact />
        ) : (
          <LoadingState label="Loading PEM keys..." compact />
        )
      ) : pemKeys.length === 0 ? (
        <EmptyState
          icon={Shield}
          title="No PEM keys imported yet"
          compact
          className="rounded-lg border border-dashed border-border/60"
        />
      ) : (
        <div className="space-y-2">
          {pemKeys.map((key) => (
            <div
              key={key.id}
              className="flex items-center justify-between rounded-lg border border-border/60 bg-card px-3 py-2.5"
            >
              <div className="flex items-center gap-2.5">
                <KeyRound className="h-4 w-4 text-muted-foreground" />
                <div>
                  <p className="text-sm font-medium">{key.alias}</p>
                  <p className="text-[11px] text-muted-foreground">
                    {key.comment && <span>{key.comment} · </span>}
                    Added {dayjs(key.created_at).format("MMM D, YYYY")}
                  </p>
                </div>
              </div>
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7 text-muted-foreground hover:text-destructive"
                aria-label={`Delete ${key.alias}`}
                onClick={() => handleDelete(key)}
              >
                <Trash2 className="h-3.5 w-3.5" />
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
              <Label htmlFor={`${id}-alias`} className="text-xs">Name</Label>
              <Input
                id={`${id}-alias`}
                value={alias}
                onChange={(e) => setAlias(e.target.value)}
                placeholder="e.g. AWS production key"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-file`} className="text-xs">Key file</Label>
              <div className="flex gap-2">
                <Input
                  id={`${id}-file`}
                  value={filePath}
                  readOnly
                  placeholder="Select a private key file"
                  className="flex-1"
                />
                <Button type="button" variant="outline" size="sm" onClick={handleBrowse}>
                  Browse
                </Button>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-comment`} className="text-xs">Comment (optional)</Label>
              <Input
                id={`${id}-comment`}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder="Notes about this key"
              />
            </div>
            {importError && (
              <p role="alert" className="break-words text-xs text-destructive">{importError}</p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={importing} onClick={() => setImportOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={handleImport}
              disabled={importing || !alias.trim() || !filePath}
            >
              {importing ? "Importing..." : "Import"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
