import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";

/** A refresh failed while older data is still on screen. */
export function LoadErrorNote({
  title,
  error,
  onRetry,
}: {
  title: string;
  error: string;
  onRetry: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex items-start gap-2 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-[11px] text-red-800 dark:text-red-200"
    >
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="font-medium">{title}</p>
        <p className="mt-0.5 break-words opacity-90">{error}</p>
      </div>
      <Button
        size="sm"
        variant="ghost"
        className="h-6 shrink-0 px-2 text-[11px]"
        onClick={onRetry}
      >
        Retry
      </Button>
    </div>
  );
}
