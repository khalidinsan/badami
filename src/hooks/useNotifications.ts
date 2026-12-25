import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import * as notificationQueries from "@/db/queries/notifications";
import { emitDataChanged, useDataChanged } from "@/lib/dataEvents";
import { toastError } from "@/lib/errors";
import type { NotificationRow } from "@/types/db";

/** The notification list. `useReminderChecker` creates the notifications. */
export function useNotifications() {
  const [unreadCount, setUnreadCount] = useState(0);
  const [notifications, setNotifications] = useState<NotificationRow[]>([]);
  const [error, setError] = useState<unknown>(null);
  const latestLoad = useRef(0);

  const refresh = useCallback(async () => {
    const load = ++latestLoad.current;
    try {
      const [count, rows] = await Promise.all([
        notificationQueries.getUnreadCount(),
        notificationQueries.getNotifications(30),
      ]);
      if (load !== latestLoad.current) return;
      setUnreadCount(count);
      setNotifications(rows);
      setError(null);
    } catch (err) {
      if (load === latestLoad.current) setError(err);
    }
  }, []);

  useEffect(() => void refresh(), [refresh]);
  useDataChanged(["notifications"], () => void refresh());

  const markAsRead = useCallback(async (id: string) => {
    try {
      await notificationQueries.markAsRead(id);
      emitDataChanged("notifications", id);
    } catch (err) {
      toastError("Couldn't mark the notification as read", err);
    }
  }, []);

  const markAllAsRead = useCallback(async () => {
    try {
      await notificationQueries.markAllAsRead();
      emitDataChanged("notifications");
    } catch (err) {
      toastError("Couldn't mark the notifications as read", err);
    }
  }, []);

  const clearAll = useCallback(async () => {
    try {
      const cleared = await notificationQueries.clearAll();
      emitDataChanged("notifications");
      const undo = async () => {
        try {
          await notificationQueries.restoreNotifications(cleared);
          emitDataChanged("notifications");
        } catch (err) {
          toastError("Couldn't restore the notifications", err, () => void undo());
        }
      };
      toast.success("Notifications cleared", {
        duration: 8_000,
        action: { label: "Undo", onClick: () => void undo() },
      });
    } catch (err) {
      toastError("Couldn't clear the notifications", err);
    }
  }, []);

  return { unreadCount, notifications, error, refresh, markAsRead, markAllAsRead, clearAll };
}
