import {
  CircleAlert,
  CircleCheck,
  Download,
  PackageCheck,
  RefreshCw,
  RotateCw,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Collapse } from "@/components/ui/motion";
import { Plate, type Tone } from "@/components/ui/plate";
import { ProgressBar } from "@/components/ui/progress";
import { Spinner } from "@/components/ui/spinner";
import { restartCost, useAppUpdater, type UpdaterStatus } from "@/hooks/useAppUpdater";
import { cn } from "@/lib/utils";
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
    installing: { title: `Installing version ${version}`, detail: have },
    ready: {
      title: `Version ${version} is ready`,
      detail: ["Restart when it suits you", restartCost(sessionCount)].filter(Boolean).join(". ") + ".",
    },
    error: {
      title: version ? "The update didn't work" : "Couldn't check for updates",
      detail: error ?? undefined,
    },
  };
  const { title, detail } = text[status];
  const isRunning = status === "checking" || status === "downloading" || status === "installing";
  const tone: Tone = status === "error" ? "danger" : status === "up-to-date" || status === "ready" ? "success" : "blue";

  return (
    <div>
      <div className="flex flex-wrap items-center gap-3">
        {isRunning ? (
          <span className="grid size-9 shrink-0 place-items-center"><Spinner className="size-5 text-primary" /></span>
        ) : (
          <Plate key={status} icon={ICONS[status]} tone={tone} className="motion-mark size-9" />
        )}
        <div key={status} className="min-w-40 flex-1 animate-[view-state-in_160ms_ease-out]" aria-live="polite">
          <p className="text-sm font-medium">{title}</p>
          {detail && (
            <p className={cn("text-xs", status === "error" ? "break-words text-danger-ink" : "text-muted-foreground")}>
              {detail}
            </p>
          )}
        </div>
        {status === "available" ? (
          <Button size="sm" onClick={() => void download()}>
            <Download />
            Download
          </Button>
        ) : status === "error" ? (
          <Button size="sm" variant="secondary" onClick={() => void (version ? download() : checkForUpdates())}>
            <RotateCw />
            Try again
          </Button>
        ) : status === "ready" ? (
          <Button size="sm" onClick={() => void restart()}>
            <RotateCw />
            Restart now
          </Button>
        ) : (
          !isRunning && (
            <Button size="sm" variant={status === "idle" ? "secondary" : "ghost"} onClick={() => void checkForUpdates()}>
              {status === "idle" ? "Check for updates" : "Check again"}
            </Button>
          )
        )}
      </div>

      <Collapse open={status === "downloading"}>
        <ProgressBar
          value={progress === null ? undefined : progress / 100}
          label="Download progress"
          className="mt-3"
        />
      </Collapse>
      <Collapse open={!!notes && (status === "available" || status === "downloading" || status === "ready")}>
        <div className="mt-3 rounded-2xl bg-well px-4 py-3">
          <h3 className="mb-1 text-xs font-semibold text-ink-2">What's new</h3>
          <p className="max-h-52 overflow-y-auto text-[13px] break-words whitespace-pre-wrap text-ink-2">
            {notes}
          </p>
        </div>
      </Collapse>
    </div>
  );
}
