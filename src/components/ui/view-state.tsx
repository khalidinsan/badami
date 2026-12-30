import type { ComponentType, ReactNode } from "react";
import { AlertCircle, RotateCcw } from "lucide-react";
import { Art, type ArtName } from "@/components/ui/art";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { errorText } from "@/lib/errors";
import { cn } from "@/lib/utils";

const layout = "flex flex-col items-center justify-center gap-3 text-center";
const spacing = (compact?: boolean) => (compact ? "px-3 py-6" : "min-h-[200px] px-6 py-12");

/**
 * First load of a view. Fades in after a moment so fast loads don't flash.
 * Don't use it while refreshing: keep showing the data that is already there.
 */
export function LoadingState({
  label = "Loading...",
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
      {art && <Art name={art} className="size-44" />}
      {!art && Icon && <Icon className={cn("text-muted-foreground/40", compact ? "h-6 w-6" : "h-9 w-9")} />}
      <div className="space-y-1">
        <p
          className={cn(
            art ? "font-display text-2xl font-bold" : "font-medium text-foreground",
            !art && (compact ? "text-xs" : "text-sm"),
          )}
        >
          {title}
        </p>
        {description && (
          <div className={cn("mx-auto max-w-md text-muted-foreground", art ? "text-sm" : "text-xs")}>{description}</div>
        )}
      </div>
      {action}
    </div>
  );
}

/** A load that failed, with its cause and a way to try again. */
export function ErrorState({
  title,
  error,
  onRetry,
  action,
  compact,
  className,
}: {
  /** What failed, such as "Couldn't load servers" */
  title: string;
  error?: unknown;
  onRetry?: () => void;
  /** Extra action beside Retry */
  action?: ReactNode;
  compact?: boolean;
  className?: string;
}) {
  return (
    <div role="alert" className={cn(layout, spacing(compact), className)}>
      <AlertCircle className={cn("text-destructive", compact ? "h-5 w-5" : "h-7 w-7")} />
      <div className="space-y-1">
        <p className={cn("font-medium text-foreground", compact ? "text-xs" : "text-sm")}>{title}</p>
        {error !== undefined && error !== null && (
          <p className="mx-auto max-w-md break-words text-xs text-muted-foreground">
            {errorText(error)}
          </p>
        )}
      </div>
      {(onRetry || action) && (
        <div className="flex items-center gap-2">
          {onRetry && (
            <Button size="sm" variant="outline" className="h-8 gap-1.5 text-xs" onClick={onRetry}>
              <RotateCcw className="h-3.5 w-3.5" />
              Retry
            </Button>
          )}
          {action}
        </div>
      )}
    </div>
  );
}
