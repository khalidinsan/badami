import {
  CircleAlert,
  CircleCheck,
  Download,
  PackageCheck,
  RefreshCw,
  RotateCcw,
  type LucideIcon,
} from "lucide-react";
import { IconPlate } from "@/components/settings/SettingsSection";
import { Button } from "@/components/ui/button";
import { ProgressBar } from "@/components/ui/progress";
import { useAppUpdater, type UpdaterStatus } from "@/hooks/useAppUpdater";
import { useServerSessionStore } from "@/stores/serverSessionStore";
import { useAppVersion } from "./useAppVersion";

const ICONS: Record<UpdaterStatus, LucideIcon> = {
  idle: RefreshCw,
  checking: RefreshCw,
  "up-to-date": CircleCheck,
  available: Download,
  downloading: Download,
  installing: PackageCheck,
  ready: PackageCheck,
  error: CircleAlert,
};

/** Check for, download, and apply updates from GitHub Releases. */
export function UpdateChecker() {
  const { status, version, notes, progress, error, checkForUpdates, download, restart } =
    useAppUpdater();
  const sessionCount = useServerSessionStore((s) => s.tabs.length);
  const current = useAppVersion();
  const have = current && `You have version ${current}`;

  const text: Record<UpdaterStatus, { title: string; detail?: string }> = {
    idle: { title: have || "Badami", detail: "Check GitHub for a newer release" },
    checking: { title: "Checking for updates", detail: have },
    "up-to-date": { title: "You're on the latest version", detail: have },
    available: { title: `Version ${version} is available`, detail: have },
    downloading: {
      title: `Downloading version ${version}`,
      detail: progress === null ? "You can keep working" : `${progress}%. You can keep working.`,
    },
    installing: { title: `Installing version ${version}` },
    ready: {
      title: `Version ${version} is ready`,
      detail: `Restart when it suits you.${
        sessionCount > 0
          ? ` This will close ${sessionCount} open server session${sessionCount === 1 ? "" : "s"}.`
          : ""
      }`,
    },
    error: {
      title: version ? "The update didn't work" : "Couldn't check for updates",
      detail: error ?? undefined,
    },
  };
  const { title, detail } = text[status];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <IconPlate icon={ICONS[status]} />
        <div className="min-w-40 flex-1" aria-live="polite">
          <p className="text-sm font-medium">{title}</p>
          {detail && (
            <p
              className={
                status === "error"
                  ? "text-xs break-words text-danger-ink"
                  : "text-xs text-muted-foreground"
              }
            >
              {detail}
            </p>
          )}
        </div>
        {status === "available" || (status === "error" && version) ? (
          <Button size="sm" onClick={() => void download()}>
            <Download />
            {status === "error" ? "Try again" : "Download"}
          </Button>
        ) : status === "ready" ? (
          <Button size="sm" onClick={() => void restart()}>
            <RotateCcw />
            Restart now
          </Button>
        ) : (
          <Button
            size="sm"
            variant="secondary"
            loading={status === "checking" || status === "downloading" || status === "installing"}
            onClick={() => void checkForUpdates()}
          >
            <RefreshCw />
            {status === "checking"
              ? "Checking"
              : status === "downloading"
                ? "Downloading"
                : status === "installing"
                  ? "Installing"
                  : status === "error"
                    ? "Try again"
                    : "Check for updates"}
          </Button>
        )}
      </div>

      {status === "downloading" && (
        <ProgressBar
          value={progress === null ? undefined : progress / 100}
          label="Download progress"
        />
      )}
      {notes && (status === "available" || status === "downloading" || status === "ready") && (
        <div className="rounded-2xl bg-well px-4 py-3">
          <h3 className="mb-1 text-xs font-semibold text-ink-2">What's new</h3>
          <p className="max-h-52 overflow-y-auto text-[13px] break-words whitespace-pre-wrap text-ink-2">
            {notes}
          </p>
        </div>
      )}
    </div>
  );
}
