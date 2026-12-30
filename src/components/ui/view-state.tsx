import type { ComponentType, ReactNode } from "react";
import { CircleAlert, RotateCcw } from "lucide-react";
import { Art, type ArtName } from "@/components/ui/art";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Plate } from "@/components/ui/plate";
import { Spinner } from "@/components/ui/spinner";
import { errorText, rawErrorText } from "@/lib/errors";
import { cn } from "@/lib/utils";

const layout = "flex flex-col items-center justify-center gap-3 text-center";
const spacing = (compact?: boolean) => (compact ? "px-3 py-6" : "min-h-[200px] px-6 py-12");

/**
 * First load of a view. Fades in after a moment so fast loads don't flash.
 * Don't use it while refreshing: keep showing the data that is already there.
 */
export function LoadingState({
  label = "Loading",
  compact,
  className,
}: {
  label?: string;
  compact?: boolean;
  className?: string;
}) {
  return (
    <div
      role="status"
      className={cn(layout, "view-state-delayed text-muted-foreground", spacing(compact), className)}
    >
      <Spinner className="size-5 text-primary" />
      <p className="text-xs">{label}</p>
    </div>
  );
}

/** Loaded, and there is nothing. Never use it for a failed load. */
export function EmptyState({
  art,
  icon: Icon,
  title,
  description,
  action,
  compact,
  className,
}: {
  /** Picture for a whole empty page. Use `icon` in small panels. */
  art?: ArtName;
  icon?: ComponentType<{ className?: string }>;
  title: string;
  description?: ReactNode;
  /** The next step, usually a Button */
  action?: ReactNode;
  compact?: boolean;
  className?: string;
}) {
  return (
    <div className={cn(layout, spacing(compact), className)}>
      {art && <Art name={art} className="size-32" />}
      {!art && Icon && <Plate icon={Icon} tone="neutral" size={compact ? "sm" : "md"} />}
      <div className="space-y-1">
        <p
          className={cn(
            art ? "font-display text-[17px] font-semibold" : "font-medium text-foreground",
            !art && (compact ? "text-xs" : "text-sm"),
          )}
        >
          {title}
        </p>
        {description && (
          <div className={cn("mx-auto max-w-md text-muted-foreground", art ? "text-[13px]" : "text-xs")}>{description}</div>
        )}
      </div>
      {action}
    </div>
  );
}

/** A load that failed, with its cause and a way to try again. The raw cause is behind "Copy details". */
export function ErrorState({
  art = "repair",
  title,
  error,
  onRetry,
  action,
  compact,
  className,
}: {
  /** Not shown when compact */
  art?: ArtName;
  /** What failed, such as "Couldn't load servers" */
  title: string;
  error?: unknown;
  onRetry?: () => void;
  /** Extra action beside Try again */
  action?: ReactNode;
  compact?: boolean;
  className?: string;
}) {
  const hasCause = error !== undefined && error !== null;
  const raw = hasCause ? rawErrorText(error) : "";
  const hasDetails = !compact && raw !== "" && raw !== errorText(error);
  return (
    <div role="alert" className={cn(layout, spacing(compact), className)}>
      {compact ? <Plate icon={CircleAlert} tone="danger" /> : <Art name={art} className="size-28" />}
      <div className="space-y-1">
        <p className={compact ? "text-[13px] font-medium" : "font-display text-[17px] font-semibold"}>{title}</p>
        {hasCause && (
          <p className={cn("mx-auto max-w-md break-words text-muted-foreground", compact ? "text-xs" : "text-[13px]")}>
            {errorText(error)}
          </p>
        )}
      </div>
      {(onRetry || action || hasDetails) && (
        <div className="flex flex-wrap items-center justify-center gap-2">
          {onRetry && (
            <Button size="sm" variant="secondary" onClick={onRetry}>
              <RotateCcw />
              Try again
            </Button>
          )}
          {action}
          {hasDetails && (
            <CopyButton text={raw} label="Copy details">
              Copy details
            </CopyButton>
          )}
        </div>
      )}
    </div>
  );
}
