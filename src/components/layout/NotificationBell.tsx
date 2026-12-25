import { useState } from "react";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import {
  AlertTriangle,
  Bell,
  Calendar,
  CheckCheck,
  Clock,
  KeyRound,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { EmptyState, ErrorState } from "@/components/ui/view-state";
import { useNotifications } from "@/hooks/useNotifications";
import { useOpenTarget } from "@/hooks/useOpenTarget";
import { cn } from "@/lib/utils";
import type { NotificationRow } from "@/types/db";

dayjs.extend(relativeTime);

const TYPES: Record<string, { icon: LucideIcon; target: (n: NotificationRow) => string }> = {
  reminder: {
    icon: Clock,
    target: (n) => (n.ref_id ? `/tasks?selected=${encodeURIComponent(n.ref_id)}` : "/tasks"),
  },
  overdue: { icon: AlertTriangle, target: () => "/tasks?list=overdue" },
  daily_summary: { icon: Calendar, target: () => "/planning" },
  expiry: { icon: KeyRound, target: () => "/credentials" },
};

const iconButton =
  "flex h-6 w-6 items-center justify-center rounded text-muted-foreground transition-colors";

export function NotificationBell() {
  const { unreadCount, notifications, error, refresh, markAsRead, markAllAsRead, clearAll } =
    useNotifications();
  const openTarget = useOpenTarget();
  const [open, setOpen] = useState(false);

  const openNotification = (n: NotificationRow) => {
    setOpen(false);
    if (!n.read) void markAsRead(n.id);
    const type = TYPES[n.type];
    if (type) openTarget(type.target(n));
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          aria-label={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : "Notifications"}
          className={cn(iconButton, "relative mr-1.5 shrink-0 hover:bg-muted/40 hover:text-foreground")}
        >
          <Bell className="h-3.5 w-3.5" />
          {unreadCount > 0 && (
            <span className="absolute -right-0.5 -top-0.5 flex h-3.5 min-w-[14px] items-center justify-center rounded-full bg-primary px-1 text-[9px] font-bold text-white">
              {unreadCount > 9 ? "9+" : unreadCount}
            </span>
          )}
        </button>
      </PopoverTrigger>

      <PopoverContent
        align="end"
        aria-label="Notifications"
        className="w-[300px] rounded-xl bg-popover p-0 shadow-xl backdrop-blur-xl"
      >
        <div className="flex h-9 items-center justify-between border-b border-border/60 px-3">
          <span className="text-xs font-semibold">Notifications</span>
          <div className="flex items-center gap-2">
            {unreadCount > 0 && (
              <button
                onClick={() => void markAllAsRead()}
                aria-label="Mark all as read"
                title="Mark all as read"
                className={cn(iconButton, "hover:text-primary")}
              >
                <CheckCheck className="h-3 w-3" />
              </button>
            )}
            {notifications.length > 0 && (
              <button
                onClick={() => {
                  setOpen(false);
                  void clearAll();
                }}
                aria-label="Clear all"
                title="Clear all"
                className={cn(iconButton, "hover:text-destructive")}
              >
                <Trash2 className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>

        <div className="max-h-[min(320px,60vh)] overflow-y-auto">
          {error !== null && notifications.length === 0 ? (
            <ErrorState
              compact
              title="Couldn't load notifications"
              error={error}
              onRetry={() => void refresh()}
            />
          ) : notifications.length === 0 ? (
            <EmptyState compact title="No notifications" />
          ) : (
            <div className="p-1">
              {notifications.map((n) => {
                const Icon = TYPES[n.type]?.icon ?? Bell;
                return (
                  <button
                    key={n.id}
                    onClick={() => openNotification(n)}
                    className={cn(
                      "flex w-full gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-muted/60",
                      !n.read && "bg-primary/5",
                    )}
                  >
                    <span
                      className={cn(
                        "mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full",
                        n.read ? "bg-muted text-muted-foreground" : "bg-primary/10 text-primary",
                      )}
                    >
                      <Icon className="h-3 w-3" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className={cn("block text-xs", !n.read && "font-medium")}>{n.title}</span>
                      {n.body && (
                        <span className="line-clamp-2 text-[11px] text-muted-foreground">{n.body}</span>
                      )}
                      <span className="mt-0.5 block text-[10px] text-muted-foreground">
                        {dayjs(n.created_at).fromNow()}
                      </span>
                    </span>
                    {!n.read && (
                      <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-primary" aria-label="Unread" />
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
