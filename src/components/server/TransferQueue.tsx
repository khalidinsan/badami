import { Ban, Check, Download, RotateCcw, Trash2, Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { isTransferActive, type TransferItem } from "@/hooks/useFileManager";

interface TransferQueueProps {
  transfers: TransferItem[];
  onClear: () => void;
  onCancel: (item: TransferItem) => void;
  onRetry: (item: TransferItem) => void;
}

export function TransferQueue({ transfers, onClear, onCancel, onRetry }: TransferQueueProps) {
  const activeCount = transfers.filter(isTransferActive).length;

  return (
    <div className="border-t border-border/40 bg-card/30">
      {/* Header */}
      <div className="flex items-center justify-between px-3 py-1.5 text-[11px]">
        <span className="font-medium text-muted-foreground">
          Transfers
          {activeCount > 0 && <span className="ml-1 text-primary">({activeCount} active)</span>}
        </span>
        {activeCount < transfers.length && (
          <Button
            variant="ghost"
            size="sm"
            className="h-5 gap-1 px-1.5 text-[10px]"
            onClick={onClear}
          >
            <Trash2 className="h-2.5 w-2.5" />
            Clear finished
          </Button>
        )}
      </div>

      {/* Items */}
      <div className="max-h-[120px] overflow-auto px-2 pb-2">
        {transfers.map((item) => (
          <div key={item.id} className="flex items-center gap-2 rounded-md px-2 py-1 text-[11px]">
            {/* Direction icon */}
            {item.direction === "download" ? (
              <Download className="h-3 w-3 shrink-0 text-blue-400" />
            ) : (
              <Upload className="h-3 w-3 shrink-0 text-green-400" />
            )}

            <div className="min-w-0 flex-1">
              <p className="truncate" title={item.remotePath}>
                {item.fileName}
              </p>
              {item.error && (
                <p className="break-words text-[10px] text-destructive" role="alert">
                  {item.error}
                </p>
              )}
            </div>

            {/* Status */}
            {item.status === "pending" && <span className="text-muted-foreground">Waiting</span>}
            {item.status === "transferring" && (
              <>
                <div
                  className="h-1 w-16 rounded-full bg-muted"
                  role="progressbar"
                  aria-label={item.fileName}
                  aria-valuenow={item.progress}
                >
                  <div
                    className="h-full rounded-full bg-primary transition-all"
                    style={{ width: `${item.progress}%` }}
                  />
                </div>
                <span className="w-8 text-right tabular-nums text-muted-foreground">
                  {item.progress}%
                </span>
              </>
            )}
            {isTransferActive(item) && (
              <Button
                variant="ghost"
                size="icon"
                className="h-5 w-5"
                onClick={() => onCancel(item)}
                aria-label={`Cancel ${item.fileName}`}
                title="Cancel"
              >
                <X className="h-3 w-3" />
              </Button>
            )}
            {item.status === "completed" && (
              <Check className="h-3 w-3 text-green-500" aria-label="Completed" />
            )}
            {item.status === "cancelled" && (
              <span className="flex items-center gap-1 text-muted-foreground">
                <Ban className="h-3 w-3" />
                Canceled
              </span>
            )}
            {/* A file from a code editor is uploaded again by saving it there */}
            {item.status === "failed" && item.expectedMtime === undefined && (
              <Button
                variant="ghost"
                size="sm"
                className="h-5 gap-1 px-1.5 text-[10px]"
                onClick={() => onRetry(item)}
              >
                <RotateCcw className="h-2.5 w-2.5" />
                Retry
              </Button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
