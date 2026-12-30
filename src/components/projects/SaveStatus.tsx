import { useEffect, useRef, type ReactNode } from "react";
import { motion } from "framer-motion";
import { AlertCircle, Check } from "lucide-react";
import { useFlash } from "@/components/ui/motion";
import { Tip } from "@/components/ui/tooltip";
import { Spinner } from "@/components/ui/spinner";
import type { AutosaveStatus } from "@/lib/autosave";
import { errorText } from "@/lib/errors";
import { cn } from "@/lib/utils";

interface Autosave {
  status: AutosaveStatus;
  error?: unknown;
  retry: () => Promise<void>;
}

/** One quiet indicator for everything that saves itself on a screen. */
export function SaveStatus({
  autosaves,
  idle,
  className,
}: {
  autosaves: Autosave[];
  /** Shown until something is edited */
  idle?: ReactNode;
  className?: string;
}) {
  const failed = autosaves.filter((a) => a.status === "error");
  const saving = autosaves.some((a) => a.status === "saving" || a.status === "pending");
  const saved = autosaves.some((a) => a.status === "saved");
  const status = failed.length > 0 ? "failed" : saving ? "saving" : saved ? "saved" : "idle";

  // "Saved" says enough for a moment. Then it is when the text was edited again.
  const [isFresh, flash] = useFlash(2000);
  const flashRef = useRef(flash);
  flashRef.current = flash;
  useEffect(() => {
    if (status === "saved") flashRef.current();
  }, [status]);
  const state = status === "saved" && !isFresh ? "rest" : status;

  return (
    <div role="status" className={cn("flex min-w-0 items-center text-xs text-muted-foreground", className)}>
      <motion.div
        key={state}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.16, ease: "easeOut" }}
        className="flex min-w-0 items-center gap-1.5"
      >
        {state === "failed" ? (
          <>
            <AlertCircle className="size-3.5 shrink-0 text-danger" aria-hidden />
            <Tip label={errorText(failed[0].error)}>
              <span className="truncate text-danger-ink">Couldn't save. Your text is still here.</span>
            </Tip>
            <button
              type="button"
              className="shrink-0 rounded-md font-semibold text-blue-ink outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => failed.forEach((a) => void a.retry())}
            >
              Try again
            </button>
          </>
        ) : state === "saving" ? (
          <>
            <Spinner className="size-3" />
            Saving
          </>
        ) : state === "saved" ? (
          <>
            <Check className="motion-mark size-3.5 text-success" aria-hidden />
            Saved
          </>
        ) : (
          idle && <span className="truncate">{state === "rest" ? "Edited just now" : idle}</span>
        )}
      </motion.div>
    </div>
  );
}
