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
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { EmptyState, ErrorState } from "@/components/ui/view-state";
import { useNotifications } from "@/hooks/useNotifications";
import { openTarget } from "@/lib/openTarget";
import { cn } from "@/lib/utils";
import type { NotificationRow } from "@/types/db";
import { TOOLBAR_BUTTON } from "./toolbarButton";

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

export function NotificationBell() {
  const { unreadCount, notifications, error, refresh, markAsRead, markAllAsRead, clearAll } =
    useNotifications();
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
          title="Notifications"
          className={cn(TOOLBAR_BUTTON, "data-[state=open]:bg-card/70 data-[state=open]:text-foreground")}
        >
          <Bell className="size-[18px]" />
          {unreadCount > 0 && (
            <span className="absolute top-0.5 right-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-primary px-1 text-[11px] leading-none font-bold text-white">
              {unreadCount > 9 ? "9+" : unreadCount}
            </span>
          )}
        </button>
      </PopoverTrigger>

      <PopoverContent align="end" aria-label="Notifications" className="w-[340px] p-0">
        <div className="flex h-12 items-center justify-between pr-2 pl-4">
          <span className="font-display text-[15px] font-semibold">Notifications</span>
          <div className="flex items-center gap-0.5">
            {unreadCount > 0 && (
              <Button
                size="icon-sm"
                variant="ghost"
                onClick={() => void markAllAsRead()}
                aria-label="Mark all as read"
                title="Mark all as read"
              >
                <CheckCheck />
              </Button>
            )}
            {notifications.length > 0 && (
              <Button
                size="icon-sm"
                variant="ghost"
                className="hover:bg-danger-soft hover:text-danger-ink"
                onClick={() => {
                  setOpen(false);
                  void clearAll();
                }}
                aria-label="Clear all"
                title="Clear all"
              >
                <Trash2 />
              </Button>
            )}
          </div>
        </div>

        <div className="max-h-[min(380px,60vh)] overflow-y-auto border-t border-border">
          {error !== null && notifications.length === 0 ? (
            <ErrorState
              compact
              title="Couldn't load notifications"
              error={error}
              onRetry={() => void refresh()}
            />
          ) : notifications.length === 0 ? (
            <EmptyState
              compact
              icon={Bell}
              title="No notifications"
              description="Reminders, overdue tasks, and expiring credentials show up here."
            />
          ) : (
            <div className="p-1.5">
              {notifications.map((n) => {
                const Icon = TYPES[n.type]?.icon ?? Bell;
                return (
                  <button
                    key={n.id}
                    onClick={() => openNotification(n)}
                    className="flex w-full gap-3 rounded-xl px-2.5 py-2 text-left transition-colors outline-none hover:bg-track/60 focus-visible:bg-track/60"
                  >
                    <span
                      className={cn(
                        "mt-0.5 grid size-7 shrink-0 place-items-center rounded-full",
                        n.read ? "bg-track text-muted-foreground" : "bg-blue-soft text-blue-ink",
                      )}
                    >
                      <Icon className="size-3.5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className={cn("block text-[13px]", !n.read && "font-semibold")}>{n.title}</span>
                      {n.body && <span className="line-clamp-2 text-xs text-ink-2">{n.body}</span>}
                      <span className="mt-0.5 block text-[11px] text-muted-foreground">
                        {dayjs(n.created_at).fromNow()}
                      </span>
                    </span>
                    {!n.read && (
                      <span
                        role="img"
                        className="mt-2 size-2 shrink-0 rounded-full bg-primary"
                        aria-label="Unread"
                      />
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
