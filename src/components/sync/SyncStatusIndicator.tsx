import { Loader2, RefreshCw } from "lucide-react";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import { cn } from "@/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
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
  const Icon = look.icon;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Sync status: ${look.label}`}
          className={cn(
            "flex w-full items-center gap-2.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors",
            "text-white/60 hover:bg-white/10 hover:text-white",
            collapsed && "justify-center px-0",
          )}
        >
          {syncing ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
          ) : (
            <span className={cn("h-2 w-2 shrink-0 rounded-full", look.dot)} />
          )}
          {!collapsed && <span className="truncate">{look.label}</span>}
        </button>
      </PopoverTrigger>

      <PopoverContent
        side={collapsed ? "right" : "top"}
        align="start"
        className="w-64 p-3"
        sideOffset={6}
      >
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium">Sync</span>
            <span className="flex items-center gap-1.5 text-xs">
              <Icon className={cn("h-3 w-3", syncing && "animate-spin")} />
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
            <p className="text-xs text-muted-foreground">
              You see the local copy from before sync was turned on. Changes are off until your
              synced data can be downloaded.
            </p>
          )}

          {problem && (
            <div className="space-y-0.5 rounded-md border border-red-500/20 bg-red-500/5 px-2 py-1.5 text-xs">
              <p className="text-red-500">{problem.title}</p>
              <p className="line-clamp-4 break-words text-muted-foreground">{problem.hint}</p>
            </div>
          )}

          <button
            type="button"
            onClick={() => void syncNow()}
            disabled={syncing}
            className={cn(
              "flex w-full items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors",
              "bg-primary/10 text-primary hover:bg-primary/20",
              syncing && "cursor-not-allowed opacity-50",
            )}
          >
            <RefreshCw className={cn("h-3 w-3", syncing && "animate-spin")} />
            {syncing ? "Syncing..." : "Sync now"}
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
