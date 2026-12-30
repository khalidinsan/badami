import { useEffect, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { readTextFile } from "@tauri-apps/plugin-fs";
import { motion } from "framer-motion";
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
import { Spinner } from "@/components/ui/spinner";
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
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{imported ? "Imported, with some notes" : "Import a collection"}</DialogTitle>
          <DialogDescription>
            {imported ? imported.summary : "From Postman, exported as a v2.0 or v2.1 JSON file."}
          </DialogDescription>
        </DialogHeader>

        {imported ? (
          <div className="min-w-0 space-y-1.5">
            <p className="text-[13px] font-semibold">Not imported, or needs your attention:</p>
            <ul className="max-h-60 list-disc space-y-1 overflow-auto rounded-2xl bg-well py-3 pr-4 pl-8 text-[13px] text-ink-2">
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
                "flex flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed px-6 py-10 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                dragOver
                  ? "border-primary bg-blue-soft"
                  : "border-input bg-well hover:border-primary/50",
              )}
            >
              {importing ? (
                <Spinner className="size-7 text-primary" />
              ) : (
                <motion.span
                  animate={{ scale: dragOver ? 1.12 : 1 }}
                  transition={{ type: "spring", stiffness: 480, damping: 18 }}
                >
                  <FileJson
                    className={cn(
                      "size-9 transition-colors",
                      dragOver ? "text-primary" : "text-muted-foreground",
                    )}
                  />
                </motion.span>
              )}
              <span className="text-sm font-semibold">
                {importing
                  ? "Importing"
                  : dragOver
                    ? "Drop to import"
                    : "Drop a file here, or click to choose one"}
              </span>
            </button>
            {error && (
              <p role="alert" className="rounded-xl bg-danger-soft px-3 py-2 text-[13px] break-words text-danger-ink">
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
