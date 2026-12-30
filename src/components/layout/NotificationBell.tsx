import { useState } from "react";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Bell, Calendar, CalendarX2, Check, KeyRound, Trash2, X, type LucideIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EASE_OUT, RollingNumber } from "@/components/ui/motion";
import { Plate, type Tone } from "@/components/ui/plate";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tip } from "@/components/ui/tooltip";
import { EmptyState, ErrorState } from "@/components/ui/view-state";
import { useNotifications } from "@/hooks/useNotifications";
import { notificationTarget } from "@/hooks/useReminderChecker";
import { openTarget } from "@/lib/openTarget";
import { cn } from "@/lib/utils";
import type { NotificationRow } from "@/types/db";
import { TOOLBAR_BUTTON } from "./toolbarButton";

dayjs.extend(relativeTime);

const LOOKS: Record<string, { icon: LucideIcon; tone: Tone }> = {
  reminder: { icon: Bell, tone: "blue" },
  overdue: { icon: CalendarX2, tone: "danger" },
  daily_summary: { icon: Calendar, tone: "blue" },
  expiry: { icon: KeyRound, tone: "almond" },
};

const isLate = (n: NotificationRow) => n.type === "overdue" || !!n.body?.startsWith("Was due ");

function when(date: string): string {
  const day = dayjs(date);
  if (day.isSame(dayjs(), "day")) return day.fromNow();
  const name = day.isSame(dayjs().subtract(1, "day"), "day") ? "Yesterday" : day.format("MMMM D");
  return `${name}, ${day.format("HH:mm")}`;
}

export function NotificationBell() {
  const { unreadCount, notifications, error, refresh, markAsRead, markAllAsRead, clearAll, remove } =
    useNotifications();
  const [open, setOpen] = useState(false);
  const still = useReducedMotion();

  const openNotification = (n: NotificationRow) => {
    setOpen(false);
    if (!n.read) void markAsRead(n.id);
    openTarget(notificationTarget(n.type, n.ref_id));
  };

  const firstEarlier = notifications.findIndex((n) => !dayjs(n.created_at).isSame(dayjs(), "day"));
  const failed = error !== null && notifications.length === 0;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tip label="Notifications" side="bottom">
        <PopoverTrigger asChild>
          <button
            aria-label={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : "Notifications"}
            className={TOOLBAR_BUTTON}
          >
            <Bell className="size-[18px]" />
            <AnimatePresence initial={false}>
              {unreadCount > 0 && (
                <motion.span
                  initial={{ scale: 0.3, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  exit={{ scale: 0.3, opacity: 0 }}
                  transition={{ duration: 0.2, ease: EASE_OUT }}
                  className="absolute top-0.5 right-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-primary px-1 text-[11px] leading-none font-bold text-white"
                >
                  <RollingNumber value={unreadCount} format={(n) => (n > 9 ? "9+" : String(n))} />
                </motion.span>
              )}
            </AnimatePresence>
          </button>
        </PopoverTrigger>
      </Tip>

      <PopoverContent
        align="end"
        aria-label="Notifications"
        className="flex w-[400px] flex-col overflow-hidden p-0"
      >
        <div className="flex h-[52px] shrink-0 items-center gap-2.5 pr-2 pl-4">
          <h2 className="font-display text-[17px] font-semibold">Notifications</h2>
          {unreadCount > 0 && (
            <>
              <Badge>{unreadCount} new</Badge>
              <Button size="sm" variant="ghost" className="ml-auto" onClick={() => void markAllAsRead()}>
                Mark all as read
              </Button>
            </>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-1.5">
          <ul>
            <AnimatePresence initial={false}>
              {notifications.map((n, i) => (
                <motion.li
                  key={n.id}
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: "auto", opacity: 1 }}
                  // After Clear all they leave one after another
                  exit={{
                    height: 0,
                    opacity: 0,
                    transition: {
                      opacity: { duration: 0.1, delay: Math.min(i, 6) * 0.025 },
                      height: { duration: still ? 0 : 0.2, delay: 0.08 + Math.min(i, 6) * 0.025, ease: EASE_OUT },
                    },
                  }}
                  transition={{ duration: still ? 0 : 0.26, ease: EASE_OUT }}
                  className="overflow-hidden"
                >
                  {(i === 0 || i === firstEarlier) && (
                    <h3 className="px-2.5 pt-1.5 pb-1 text-[11px] font-semibold text-muted-foreground">
                      {firstEarlier === -1 || i < firstEarlier ? "Today" : "Earlier"}
                    </h3>
                  )}
                  <Row
                    notification={n}
                    onOpen={() => openNotification(n)}
                    onRead={() => void markAsRead(n.id)}
                    onRemove={() => void remove(n.id)}
                  />
                </motion.li>
              ))}
            </AnimatePresence>
          </ul>
          {failed ? (
            <ErrorState
              title="Couldn't load notifications"
              error={error}
              onRetry={() => void refresh()}
              className="min-h-0 py-6"
            />
          ) : (
            notifications.length === 0 && (
              <EmptyState
                icon={Bell}
                title="All caught up"
                description="Reminders, late tasks, and keys that expire show up here."
                className="motion-page min-h-0 py-6"
              />
            )
          )}
        </div>
        {notifications.length > 0 && (
          <div className="shrink-0 bg-well px-3 py-2.5">
            <Button size="sm" variant="destructive" onClick={() => void clearAll()}>
              <Trash2 />
              Clear all
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

const ROW_BUTTON =
  "elev-card grid size-7 place-items-center rounded-full bg-card outline-none focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3.5";

function Row({
  notification: n,
  onOpen,
  onRead,
  onRemove,
}: {
  notification: NotificationRow;
  onOpen: () => void;
  onRead: () => void;
  onRemove: () => void;
}) {
  const look = LOOKS[n.type] ?? LOOKS.reminder;
  const late = isLate(n);
  return (
    <div className="group relative rounded-xl transition-colors focus-within:bg-blue-soft hover:bg-blue-soft">
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full gap-3 rounded-xl px-2.5 py-2 pr-8 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <Plate icon={look.icon} tone={late ? "danger" : look.tone} className="mt-0.5" />
        <span className="min-w-0 flex-1 text-xs leading-4">
          <span className="line-clamp-2 text-[13px] leading-[18px] font-semibold [overflow-wrap:anywhere]">{n.title}</span>
          {n.body && <span className="line-clamp-2 text-ink-2 [overflow-wrap:anywhere]">{n.body}</span>}
          <span className="flex items-center gap-2 pt-0.5 font-medium text-muted-foreground">
            {when(n.created_at)}
            {late && <Badge variant="destructive">Overdue</Badge>}
          </span>
        </span>
      </button>
      <AnimatePresence initial={false}>
        {!n.read && (
          <motion.span
            role="img"
            aria-label="Unread"
            exit={{ scale: 0 }}
            transition={{ duration: 0.2 }}
            className="absolute top-3.5 right-3.5 size-2 rounded-full bg-primary group-focus-within:opacity-0 group-hover:opacity-0"
          />
        )}
      </AnimatePresence>
      <span
        className={cn(
          "absolute top-2 right-2 flex gap-1.5 opacity-0 transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100",
        )}
      >
        {!n.read && (
          <Tip label="Mark as read">
            <button type="button" aria-label={`Mark ${n.title} as read`} onClick={onRead} className={cn(ROW_BUTTON, "text-blue-ink")}>
              <Check />
            </button>
          </Tip>
        )}
        <Tip label="Remove">
          <button type="button" aria-label={`Remove ${n.title}`} onClick={onRemove} className={cn(ROW_BUTTON, "text-ink-2 hover:text-foreground")}>
            <X />
          </button>
        </Tip>
      </span>
    </div>
  );
}
