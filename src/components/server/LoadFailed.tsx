import { useState, type ReactNode } from "react";
import { RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Collapse } from "@/components/ui/motion";
import { EmptyState } from "@/components/ui/view-state";
import { explainRefusal } from "@/lib/serverErrors";

/** A whole view that couldn't load: plain words first, the raw reason is one click away. */
export function LoadFailed({
  title,
  error,
  username,
  onRetry,
  actions,
  className,
}: {
  title: string;
  error: unknown;
  /** Who is signed in, for a folder that this user may not open */
  username?: string;
  onRetry: () => void;
  /** Beside Try again */
  actions?: ReactNode;
  className?: string;
}) {
  const [details, setDetails] = useState(false);
  const { text, raw } = explainRefusal(error, { username, action: "read" });
  return (
    <div role="alert" className={className}>
      <EmptyState
        art="repair"
        title={title}
        description={
          <>
            {text}
            <Collapse open={details}>
              <p className="mt-3 max-h-32 overflow-y-auto rounded-xl bg-well px-3 py-2 text-left font-mono text-xs break-words whitespace-pre-wrap text-ink-2">
                {raw}
              </p>
            </Collapse>
          </>
        }
        action={
          <div className="flex flex-wrap items-center justify-center gap-2">
            {actions}
            <Button onClick={onRetry}>
              <RotateCw />
              Try again
            </Button>
            {raw && (
              <Button variant="ghost" aria-expanded={details} onClick={() => setDetails(!details)}>
                {details ? "Hide details" : "Show details"}
              </Button>
            )}
          </div>
        }
      />
    </div>
  );
}
