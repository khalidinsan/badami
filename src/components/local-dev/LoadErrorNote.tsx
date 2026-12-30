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
      className="flex items-start gap-2.5 rounded-2xl bg-danger-soft px-3.5 py-2.5 text-xs text-danger-ink"
    >
      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="font-semibold">{title}</p>
        <p className="mt-0.5 break-words">{error}</p>
      </div>
      <Button size="xs" variant="ghost" className="text-danger-ink" onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}
