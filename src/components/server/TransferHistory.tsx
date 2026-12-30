import { useEffect, useState, useCallback } from "react";
import { motion } from "framer-motion";
import { Ban, Check, CircleAlert, Download, History, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CloseButton } from "@/components/ui/dialog";
import { EASE_OUT } from "@/components/ui/motion";
import { Notice } from "@/components/ui/notice";
import { Skeleton } from "@/components/ui/skeleton";
import { confirmAction } from "@/lib/confirm";
import { explainRefusal } from "@/lib/serverErrors";
import * as serverQueries from "@/db/queries/servers";
import type { TransferHistoryRow } from "@/types/db";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";

dayjs.extend(relativeTime);

interface TransferHistoryProps {
  serverId: string;
  serverName: string;
  onClose: () => void;
}

export function TransferHistory({ serverId, serverName, onClose }: TransferHistoryProps) {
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

  const handleClear = () =>
    void confirmAction({
      title: "Clear the transfer history?",
      description: `The list for ${serverName} is deleted. The files stay where they are. You can't undo this.`,
      icon: History,
      tone: "amber",
      confirmLabel: "Clear history",
      cancelLabel: "Keep it",
      destructive: true,
      run: async () => {
        await serverQueries.clearTransferHistory(serverId);
        setEntries([]);
      },
      runningLabel: "Clearing",
      failedTitle: "Couldn't clear the transfer history",
    });

  return (
    <motion.section
      aria-label="Transfer history"
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: "auto", opacity: 1 }}
      exit={{ height: 0, opacity: 0, transition: { duration: 0.2, ease: EASE_OUT } }}
      transition={{ duration: 0.26, ease: EASE_OUT }}
      className="shrink-0 overflow-hidden"
    >
      <div className="mx-3 mt-2 mb-3 rounded-2xl bg-well p-3">
        <div className="flex h-8 items-center gap-2 pl-1">
          <History className="size-4 text-muted-foreground" />
          <h3 className="flex-1 text-[13px] font-semibold">Transfer history</h3>
          {!!entries?.length && (
            <Button variant="ghost" size="sm" onClick={handleClear}>
              <Trash2 />
              Clear history
            </Button>
          )}
          <CloseButton label="Close transfer history" onClick={onClose} />
        </div>

        <div className="max-h-[min(200px,33vh)] overflow-y-auto">
          {error ? (
            <Notice
              title="Couldn't load the transfer history"
              className="mt-2"
              action={
                <Button size="xs" variant="ghost" className="text-blue-ink" onClick={() => void load()}>
                  Try again
                </Button>
              }
            >
              {explainRefusal(error).text}
            </Notice>
          ) : !entries ? (
            <div role="status" aria-label="Loading the transfer history" className="space-y-2 p-1 pt-2">
              <Skeleton className="h-5 w-3/4" />
              <Skeleton className="h-5 w-1/2" />
            </div>
          ) : entries.length === 0 ? (
            <div className="py-4 text-center">
              <p className="text-[13px] font-semibold">No transfers yet</p>
              <p className="text-xs text-muted-foreground">Files you upload or download are listed here.</p>
            </div>
          ) : (
            <ul className="pr-16">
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
      </div>
    </motion.section>
  );
}
