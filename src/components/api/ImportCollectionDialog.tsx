import { useEffect, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { readTextFile } from "@tauri-apps/plugin-fs";
import { motion } from "framer-motion";
import { CircleAlert, Download, FileJson, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFoot, DialogHead } from "@/components/ui/dialog";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import { Plate } from "@/components/ui/plate";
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
  /** Name of the file that is being read */
  const [importing, setImporting] = useState<string | null>(null);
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
      setError("Choose a .json file");
      return;
    }
    importingRef.current = true;
    setImporting(name.split(/[\\/]/).pop() ?? name);
    setError("");
    try {
      const { tree, warnings } = parsePostman(await read(), projectId ?? null);
      await importCollection(tree);
      const n = tree.requests.length;
      const summary = `${n} ${n === 1 ? "request is" : "requests are"} in ${tree.collection.name}`;
      if (warnings.length > 0) {
        setImported({ summary, warnings });
      } else {
        toast.success("Collection imported", { description: summary });
        onClose();
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      importingRef.current = false;
      setImporting(null);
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
      <DialogContent size="md">
        <DialogHead
          lead={imported ? <Plate icon={TriangleAlert} tone="warning" size="md" className="motion-mark" /> : Download}
          title={imported ? "Imported, with some notes" : "Import a collection"}
          description={imported ? `${imported.summary}.` : "From Postman, a JSON file in version 2.0 or 2.1."}
        />
        <DialogBody>
          {imported ? (
            <div className="min-w-0 space-y-2">
              <p className="text-[13px] font-semibold">Not imported, or needs a look</p>
              <ul className="space-y-2 rounded-2xl bg-well px-4 py-3 text-[13px] leading-[18px] text-ink-2">
                {imported.warnings.map((warning, i) => (
                  <li key={i} className="flex gap-2.5">
                    <CircleAlert className="mt-px size-4 shrink-0 text-warning-ink" />
                    <span className="min-w-0 [overflow-wrap:anywhere]">{warning}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <>
              <button
                type="button"
                disabled={!!importing}
                onClick={() => fileRef.current?.click()}
                className={cn(
                  "flex h-40 w-full flex-col items-center justify-center gap-2.5 rounded-2xl border-[1.5px] px-6 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  dragOver
                    ? "border-primary bg-blue-soft text-blue-ink"
                    : "border-dashed border-input bg-well hover:border-primary/50",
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
                      className={cn("size-8 transition-colors", dragOver ? "text-primary" : "text-ink-2")}
                    />
                  </motion.span>
                )}
                <span role="status" className="text-sm font-semibold">
                  {importing
                    ? "Importing"
                    : dragOver
                      ? "Drop to import"
                      : "Drop a file here, or click to choose one"}
                </span>
                {importing && <span className="max-w-full truncate text-xs text-muted-foreground">{importing}</span>}
              </button>
              <NoticeSlot className="pt-3">
                {error && <Notice title="Nothing was imported">{error}</Notice>}
              </NoticeSlot>
            </>
          )}
        </DialogBody>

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

        <DialogFoot>
          <Button variant={imported ? "default" : "ghost"} disabled={!!importing} onClick={onClose}>
            {imported ? "Done" : "Cancel"}
          </Button>
        </DialogFoot>
      </DialogContent>
    </Dialog>
  );
}
