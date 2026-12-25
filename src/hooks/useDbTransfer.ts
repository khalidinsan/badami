import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { toast } from "sonner";
import { v4 as uuidv4 } from "uuid";
import { useUnsavedInTab } from "@/components/layout/TabActive";
import { cancelOperation, type TransferProgress } from "@/lib/dbApi";
import { toastError } from "@/lib/errors";

/**
 * Runs one export or import at a time, with its progress and Cancel. `name`
 * says what would be cut short by quitting or closing the page meanwhile.
 */
export function useDbTransfer(name: string) {
  const [running, setRunning] = useState(false);
  useUnsavedInTab(running ? name : null);
  const [cancelling, setCancelling] = useState(false);
  const [progress, setProgress] = useState<TransferProgress | null>(null);
  const current = useRef<string | null>(null);

  const run = useCallback(async <T>(start: (operationId: string) => Promise<T>): Promise<T> => {
    const operationId = uuidv4();
    current.current = operationId;
    setRunning(true);
    setCancelling(false);
    setProgress(null);
    let unlisten: (() => void) | undefined;
    try {
      unlisten = await listen<TransferProgress>("dbc-transfer-progress", ({ payload }) => {
        if (payload.operation_id === operationId) setProgress(payload);
      });
      return await start(operationId);
    } finally {
      unlisten?.();
      current.current = null;
      setRunning(false);
    }
  }, []);

  /** The transfer ends by itself after this, with a result that says it was cancelled. */
  const cancel = useCallback(async () => {
    if (!current.current) return;
    setCancelling(true);
    try {
      await cancelOperation(current.current);
    } catch (err) {
      setCancelling(false);
      toastError("Couldn't cancel", err);
    }
  }, []);

  // Nobody could see the progress or the result anymore
  useEffect(
    () => () => {
      if (!current.current) return;
      cancelOperation(current.current).catch(console.error);
      toast.info("The transfer was stopped because its tab was closed");
    },
    [],
  );

  return { running, cancelling, progress, run, cancel };
}
