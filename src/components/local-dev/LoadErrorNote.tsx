import { RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { Spinner } from "@/components/ui/spinner";

/** A load failed. Red when there is nothing to show, amber when older data is still on screen. */
export function LoadErrorNote({
  title,
  error,
  onRetry,
  stale,
}: {
  title: string;
  error: string;
  onRetry: () => void;
  /** Older data is still on screen */
  stale?: boolean;
}) {
  return (
    <Notice
      tone={stale ? "warning" : "danger"}
      title={title}
      action={
        <Button size="sm" variant="outline" onClick={onRetry}>
          <RotateCw />
          Try again
        </Button>
      }
    >
      {error}
    </Notice>
  );
}

/** What is being looked up, in one quiet line. */
export function LoadingLine({ children }: { children: string }) {
  return (
    <p role="status" className="view-state-delayed flex items-center gap-2 text-[13px] text-ink-2">
      <Spinner className="size-4 text-primary" />
      {children}
    </p>
  );
}
