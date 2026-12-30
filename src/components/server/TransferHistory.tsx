import { useEffect, useState, useCallback } from "react";
import { motion } from "framer-motion";
import { Ban, Check, CircleAlert, Download, History, Trash2, Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, ErrorState } from "@/components/ui/view-state";
import { toastError } from "@/lib/errors";
import * as serverQueries from "@/db/queries/servers";
import type { TransferHistoryRow } from "@/types/db";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";

dayjs.extend(relativeTime);

interface TransferHistoryProps {
  serverId: string;
  onClose: () => void;
}

export function TransferHistory({ serverId, onClose }: TransferHistoryProps) {
  const [entries, setEntries] = useState<TransferHistoryRow[] | null>(null);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setEntries(await serverQueries.getTransferHistory(serverId, 100));
    } catch (err) {
      setError(err);
    }
  }, [serverId]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleClear = useCallback(async () => {
    try {
      await serverQueries.clearTransferHistory(serverId);
      setEntries([]);
    } catch (err) {
      toastError("Couldn't clear the transfer history", err);
    }
  }, [serverId]);

  return (
    <motion.section
      aria-label="Transfer history"
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 16 }}
      transition={{ type: "spring", stiffness: 420, damping: 34 }}
      // Room on the right for the floating AI button
      className="mr-20 mt-2 mb-3 ml-3 shrink-0 rounded-xl bg-well p-3"
    >
      <div className="flex h-8 items-center gap-2 pl-1">
        <History className="size-4 text-muted-foreground" />
        <h3 className="flex-1 text-[13px] font-semibold">Transfer history</h3>
        {!!entries?.length && (
          <Button variant="ghost" size="sm" onClick={handleClear}>
            <Trash2 />
            Clear
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onClose}
          aria-label="Close transfer history"
          title="Close"
        >
          <X />
        </Button>
      </div>

      <div className="max-h-[200px] overflow-y-auto">
        {error ? (
          <ErrorState compact title="Couldn't load the transfer history" error={error} onRetry={load} />
        ) : !entries ? (
          <div role="status" aria-label="Loading the transfer history" className="space-y-2 p-1 pt-2">
            <Skeleton className="h-5 w-3/4" />
            <Skeleton className="h-5 w-1/2" />
          </div>
        ) : entries.length === 0 ? (
          <EmptyState compact title="No transfers yet" description="Files you upload or download are listed here." />
        ) : (
          <ul>
            {entries.map((entry) => (
              <li key={entry.id} className="flex min-h-8 items-center gap-2 px-1 text-xs">
                {entry.direction === "download" ? (
                  <Download className="size-3.5 shrink-0 text-blue-ink" aria-label="Download" />
                ) : (
                  <Upload className="size-3.5 shrink-0 text-blue-ink" aria-label="Upload" />
                )}
                <span
                  className="min-w-0 flex-1 truncate"
                  title={[entry.remote_path, entry.error_message].filter(Boolean).join("\n")}
                >
                  {entry.remote_path.split("/").pop() || entry.remote_path}
                </span>
                {entry.status === "completed" ? (
                  <span className="flex shrink-0 items-center gap-1 text-success-ink">
                    <Check className="size-3.5" /> Done
                  </span>
                ) : entry.status === "cancelled" ? (
                  <span className="flex shrink-0 items-center gap-1 text-muted-foreground">
                    <Ban className="size-3.5" /> Canceled
                  </span>
                ) : (
                  <span className="flex shrink-0 items-center gap-1 text-danger-ink">
                    <CircleAlert className="size-3.5" /> Failed
                  </span>
                )}
                <span className="w-24 shrink-0 truncate text-right text-muted-foreground">
                  {dayjs(entry.transferred_at).fromNow()}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </motion.section>
  );
}
