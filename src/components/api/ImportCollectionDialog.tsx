import { useEffect, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { readTextFile } from "@tauri-apps/plugin-fs";
import { FileJson } from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useTabActive } from "@/components/layout/TabActive";
import { errorText } from "@/lib/errors";
import { parsePostman } from "@/lib/postmanImporter";
import { cn } from "@/lib/utils";
import { useApiStore } from "@/stores/apiStore";

interface ImportCollectionDialogProps {
  open: boolean;
  onClose: () => void;
  /** Link the imported collection to this project */
  projectId?: string;
}

interface Imported {
  summary: string;
  warnings: string[];
}

export function ImportCollectionDialog({ open, onClose, projectId }: ImportCollectionDialogProps) {
  const { isActive } = useTabActive();
  const importCollection = useApiStore((s) => s.importCollection);
  const [dragOver, setDragOver] = useState(false);
  const [importing, setImporting] = useState(false);
  const importingRef = useRef(false);
  const [error, setError] = useState("");
  /** Set when something in the file could not be imported */
  const [imported, setImported] = useState<Imported | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setError("");
    setImported(null);
    setDragOver(false);
  }, [open]);

  const importFile = async (name: string, read: () => Promise<string>) => {
    if (importingRef.current) return;
    if (!name.toLowerCase().endsWith(".json")) {
      setError("Choose a .json file.");
      return;
    }
    importingRef.current = true;
    setImporting(true);
    setError("");
    try {
      const { tree, warnings } = parsePostman(await read(), projectId ?? null);
      await importCollection(tree);
      const n = tree.requests.length;
      const summary = `Imported ${n} ${n === 1 ? "request" : "requests"} into "${tree.collection.name}"`;
      if (warnings.length > 0) {
        setImported({ summary, warnings });
      } else {
        toast.success(summary);
        onClose();
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      importingRef.current = false;
      setImporting(false);
    }
  };

  // Tauri handles files from the desktop itself. The browser's drop events never fire.
  const latestImport = useRef(importFile);
  latestImport.current = importFile;
  const listening = open && isActive && !imported;
  useEffect(() => {
    if (!listening) return;
    let closed = false;
    let unlisten: (() => void) | undefined;
    getCurrentWebview()
      .onDragDropEvent(({ payload }) => {
        if (closed) return;
        if (payload.type === "enter" || payload.type === "over") {
          setDragOver(true);
          return;
        }
        setDragOver(false);
        const path = payload.type === "drop" ? payload.paths[0] : undefined;
        if (path) void latestImport.current(path, () => readTextFile(path));
      })
      .then((stop) => {
        if (closed) stop();
        else unlisten = stop;
      })
      // Choosing a file still works.
      .catch(console.error);
    return () => {
      closed = true;
      unlisten?.();
    };
  }, [listening]);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !importing && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle className="text-sm">Import Collection</DialogTitle>
          <DialogDescription className="text-xs">
            {imported ? imported.summary : "Postman collections, exported as v2.0 or v2.1 JSON."}
          </DialogDescription>
        </DialogHeader>

        {imported ? (
          <div className="min-w-0 space-y-1.5">
            <p className="text-xs font-medium">Not imported, or needs your attention:</p>
            <ul className="max-h-60 list-disc space-y-1 overflow-auto pl-4 text-xs text-muted-foreground">
              {imported.warnings.map((warning, i) => (
                <li key={i} className="break-words">
                  {warning}
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <>
            <button
              type="button"
              disabled={importing}
              onClick={() => fileRef.current?.click()}
              className={cn(
                "flex flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed px-6 py-10 transition-colors disabled:opacity-60",
                dragOver
                  ? "border-[#007AFF] bg-[#007AFF]/10"
                  : "border-border hover:border-muted-foreground/40 hover:bg-muted/30",
              )}
            >
              {importing ? (
                <span className="h-6 w-6 animate-spin rounded-full border-2 border-[#007AFF] border-t-transparent" />
              ) : (
                <FileJson
                  className={cn(
                    "h-10 w-10 transition-colors",
                    dragOver ? "text-[#007AFF]" : "text-muted-foreground/40",
                  )}
                />
              )}
              <span className="text-sm font-medium">
                {importing
                  ? "Importing..."
                  : dragOver
                    ? "Drop to import"
                    : "Drop a file here, or click to browse"}
              </span>
            </button>
            {error && (
              <p role="alert" className="break-words text-xs text-destructive">
                Nothing was imported. {error}
              </p>
            )}
          </>
        )}

        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void importFile(file.name, () => file.text());
            // So that the same file can be chosen again
            e.target.value = "";
          }}
        />

        <DialogFooter>
          <Button
            variant={imported ? "default" : "ghost"}
            size="sm"
            disabled={importing}
            onClick={onClose}
          >
            {imported ? "Done" : "Cancel"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
