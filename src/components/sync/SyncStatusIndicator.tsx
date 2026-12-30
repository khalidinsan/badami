import { useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { KeyRound, RefreshCw } from "lucide-react";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Plate, type Tone } from "@/components/ui/plate";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { useSettingsStore } from "@/stores/settingsStore";
import { describeSyncError, syncNow, useSyncStore } from "@/stores/syncStore";
import { ChangeTokenDialog } from "./ChangeTokenDialog";
import { useSyncLook } from "./syncStatus";

dayjs.extend(relativeTime);

export function SyncStatusIndicator({ collapsed }: { collapsed: boolean }) {
  const { enabled, read_only, status, last_synced_at, error } = useSyncStore();
  const showStatus = useSettingsStore((s) => s.settings.sync_show_status !== "false");
  const look = useSyncLook();
  const [open, setOpen] = useState(false);
  const [changingToken, setChangingToken] = useState(false);

  // A read-only app needs an explanation, whatever the setting says
  if (!enabled || (!showStatus && !read_only)) return null;

  const syncing = status === "syncing";
  const problem = error && !syncing ? describeSyncError(error) : null;
  const lastTime = last_synced_at ? dayjs(last_synced_at).fromNow() : null;

  const changeToken = (
    <Button
      size="sm"
      onClick={() => {
        setOpen(false);
        setChangingToken(true);
      }}
    >
      <KeyRound />
      Change token
    </Button>
  );
  const sync = (label: string, className?: string, variant: "secondary" | "ghost" = "secondary") => (
    <Button size="sm" variant={variant} className={className} onClick={() => void syncNow()}>
      {variant === "secondary" && <RefreshCw />}
      {label}
    </Button>
  );

  let tone: Tone = "neutral";
  let title: string = look.label;
  let line: string | null = lastTime ? `Last time ${lastTime}` : null;
  let text: string | null = null;
  let actions: ReactNode = null;
  if (syncing) {
    // The spinner and the word say it
  } else if (read_only) {
    tone = "warning";
    line = "Changes are off for now";
    text = "You see the copy from before sync was turned on. It ends by itself once your synced data is here.";
    actions = problem?.fix === "token" ? <>{changeToken}{sync("Try again", undefined, "ghost")}</> : sync("Try now", "w-full");
  } else if (problem) {
    tone = "danger";
    title = problem.title;
    line = problem.reason;
    text = problem.next || null;
    actions = problem.fix === "token" ? <>{changeToken}{sync("Try again", undefined, "ghost")}</> : sync("Try again", "w-full");
  } else {
    if (status === "synced") {
      tone = "success";
      line = lastTime;
    } else if (status === "pending") {
      tone = "warning";
    }
    actions = sync("Sync now", "w-full");
  }

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={`Sync status: ${look.label}`}
            className={cn(
              "flex h-7 w-full items-center gap-[17px] rounded-xl px-3.5 text-xs text-muted-foreground outline-none transition-colors hover:bg-card/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50",
              collapsed && "justify-center px-0",
            )}
          >
            {syncing ? (
              <Spinner className="size-3.5 text-blue-ink" />
            ) : (
              <look.icon key={status} className={cn("motion-mark size-3.5 shrink-0", look.ink)} />
            )}
            {!collapsed && <span className="truncate">{look.label}</span>}
          </button>
        </PopoverTrigger>

        <PopoverContent side={collapsed ? "right" : "top"} align="start" aria-label="Sync" className="w-[280px] p-3.5">
          <div role="status" className="flex items-center gap-3">
            {syncing ? (
              <span className="grid size-8 shrink-0 place-items-center"><Spinner className="size-5 text-blue-ink" /></span>
            ) : (
              <Plate key={title} icon={look.icon} tone={tone} className="motion-mark" />
            )}
            <div className="min-w-0">
              <div className="text-[13px] leading-[18px] font-semibold">{title}</div>
              {line && <div className="line-clamp-4 text-xs leading-4 break-words text-ink-2">{line}</div>}
            </div>
          </div>
          <AnimatePresence initial={false}>
            {actions && (
              <motion.div
                key="more"
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.2, ease: "easeOut" }}
                className="-mx-1 overflow-hidden px-1"
              >
                {text && <p className="pt-3 text-xs leading-[18px] text-ink-2">{text}</p>}
                <div className="flex gap-2 pt-3 pb-1">{actions}</div>
              </motion.div>
            )}
          </AnimatePresence>
        </PopoverContent>
      </Popover>
      {changingToken && <ChangeTokenDialog onClose={() => setChangingToken(false)} />}
    </>
  );
}
