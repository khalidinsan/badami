import { AlertCircle, Check, Loader2 } from "lucide-react";
import type { AutosaveStatus } from "@/lib/autosave";
import { errorText } from "@/lib/errors";
import { cn } from "@/lib/utils";

interface Autosave {
  status: AutosaveStatus;
  error?: unknown;
  retry: () => Promise<void>;
}

/** One quiet indicator for everything that saves itself on a screen. */
export function SaveStatus({ autosaves, className }: { autosaves: Autosave[]; className?: string }) {
  const failed = autosaves.filter((a) => a.status === "error");
  const saving = autosaves.some((a) => a.status === "saving" || a.status === "pending");
  const saved = autosaves.some((a) => a.status === "saved");

  return (
    <div
      role="status"
      className={cn("flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground", className)}
    >
      {failed.length > 0 ? (
        <>
          <AlertCircle className="h-3 w-3 text-destructive" aria-hidden />
          <span className="text-destructive" title={errorText(failed[0].error)}>
            Couldn't save
          </span>
          <button
            type="button"
            className="font-medium text-foreground underline-offset-2 hover:underline"
            onClick={() => failed.forEach((a) => void a.retry())}
          >
            Retry
          </button>
        </>
      ) : saving ? (
        <>
          <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
          Saving…
        </>
      ) : saved ? (
        <>
          <Check className="h-3 w-3" aria-hidden />
          Saved
        </>
      ) : null}
    </div>
  );
}
