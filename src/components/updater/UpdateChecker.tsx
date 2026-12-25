import { AlertCircle, CheckCircle2, Download, Loader2, RefreshCw, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useAppUpdater } from "@/hooks/useAppUpdater";
import { useServerSessionStore } from "@/stores/serverSessionStore";

/** Check for, download, and apply updates from GitHub Releases. */
export function UpdateChecker({ compact = false }: { compact?: boolean }) {
  const { status, version, notes, progress, error, checkForUpdates, download, restart } =
    useAppUpdater();
  const sessionCount = useServerSessionStore((s) => s.tabs.length);

  return (
    <div
      className={cn(
        "flex items-center gap-3",
        compact ? "justify-between" : "flex-col text-center",
      )}
    >
      <div className="min-w-0 flex-1 space-y-0.5" aria-live="polite">
        {status === "idle" && (
          <p className="text-sm text-muted-foreground">Check GitHub for a newer release</p>
        )}
        {status === "checking" && (
          <p className="text-sm text-muted-foreground">Checking for updates...</p>
        )}
        {status === "up-to-date" && (
          <p className="flex items-center gap-1.5 text-sm text-emerald-600 dark:text-emerald-400">
            <CheckCircle2 className="h-3.5 w-3.5" />
            You&apos;re on the latest version
          </p>
        )}
        {status === "available" && (
          <>
            <p className="text-sm font-medium text-foreground">Version {version} is available</p>
            {notes && (
              <p className="mt-0.5 line-clamp-3 whitespace-pre-wrap text-xs text-muted-foreground">
                {notes}
              </p>
            )}
          </>
        )}
        {status === "downloading" && (
          <div className="space-y-1.5">
            <p className="text-sm text-muted-foreground">
              Downloading version {version}
              {progress === null ? "..." : ` (${progress}%)`}
            </p>
            {progress !== null && (
              <div
                role="progressbar"
                aria-label="Download progress"
                aria-valuenow={progress}
                aria-valuemin={0}
                aria-valuemax={100}
                className="h-1.5 w-full max-w-xs overflow-hidden rounded-full bg-muted"
              >
                <div
                  className="h-full rounded-full bg-primary transition-[width] duration-200"
                  style={{ width: `${progress}%` }}
                />
              </div>
            )}
          </div>
        )}
        {status === "installing" && (
          <p className="text-sm text-muted-foreground">Installing version {version}...</p>
        )}
        {status === "ready" && (
          <>
            <p className="text-sm font-medium text-foreground">Version {version} is ready</p>
            <p className="text-xs text-muted-foreground">
              Restart when it suits you.
              {sessionCount > 0 &&
                ` This will close ${sessionCount} open server session${sessionCount === 1 ? "" : "s"}.`}
            </p>
          </>
        )}
        {status === "error" && (
          <p className="flex items-start gap-1.5 text-left text-sm text-destructive">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 break-words">{error}</span>
          </p>
        )}
      </div>

      {status === "available" || (status === "error" && version) ? (
        <Button size="sm" className="shrink-0 gap-1.5" onClick={() => void download()}>
          <Download className="h-3.5 w-3.5" />
          {status === "error" ? "Retry download" : "Download"}
        </Button>
      ) : status === "ready" ? (
        <Button size="sm" className="shrink-0 gap-1.5" onClick={() => void restart()}>
          <RotateCcw className="h-3.5 w-3.5" />
          Restart now
        </Button>
      ) : (
        <Button
          size="sm"
          variant="outline"
          className="shrink-0 gap-1.5"
          disabled={status === "checking" || status === "downloading" || status === "installing"}
          onClick={() => void checkForUpdates()}
        >
          {status === "checking" || status === "downloading" || status === "installing" ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5" />
          )}
          {status === "error" ? "Retry" : "Check for updates"}
        </Button>
      )}
    </div>
  );
}
