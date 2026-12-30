import { RefreshCw } from "lucide-react";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { useSettingsStore } from "@/stores/settingsStore";
import { describeSyncError, syncNow, useSyncStore } from "@/stores/syncStore";
import { useSyncLook } from "./syncStatus";

dayjs.extend(relativeTime);

export function SyncStatusIndicator({ collapsed }: { collapsed: boolean }) {
  const { enabled, read_only, status, last_synced_at, error } = useSyncStore();
  const showStatus = useSettingsStore((s) => s.settings.sync_show_status !== "false");
  const look = useSyncLook();

  // A read-only app needs an explanation, whatever the setting says
  if (!enabled || (!showStatus && !read_only)) return null;

  const syncing = status === "syncing";
  const problem = error ? describeSyncError(error) : null;
  const mark = syncing ? (
    <Spinner className="size-3.5 text-blue-ink" />
  ) : (
    <look.icon className={cn("size-3.5 shrink-0", look.ink)} />
  );

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Sync status: ${look.label}`}
          className={cn(
            "flex h-7 w-full items-center gap-[17px] rounded-xl px-3.5 text-xs text-muted-foreground transition-colors outline-none hover:bg-card/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50",
            collapsed && "justify-center px-0",
          )}
        >
          {mark}
          {!collapsed && <span className="truncate">{look.label}</span>}
        </button>
      </PopoverTrigger>

      <PopoverContent side={collapsed ? "right" : "top"} align="start" className="w-72" sideOffset={6}>
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="font-display text-[15px] font-semibold">Sync</span>
            <span className="flex items-center gap-1.5 text-xs font-medium text-ink-2">
              {mark}
              {look.label}
            </span>
          </div>

          {last_synced_at && (
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>Last synced</span>
              <span>{dayjs(last_synced_at).fromNow()}</span>
            </div>
          )}

          {read_only && (
            <p className="text-xs text-ink-2">
              You see the local copy from before sync was turned on. Changes are off until your
              synced data can be downloaded.
            </p>
          )}

          {problem && (
            <div className="space-y-0.5 rounded-xl bg-danger-soft px-3 py-2 text-xs">
              <p className="font-semibold text-danger-ink">{problem.title}</p>
              <p className="line-clamp-4 break-words text-ink-2">{problem.hint}</p>
            </div>
          )}

          <Button
            size="sm"
            variant="secondary"
            className="w-full"
            loading={syncing}
            onClick={() => void syncNow()}
          >
            <RefreshCw />
            {syncing ? "Syncing..." : "Sync now"}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
