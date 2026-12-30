import dayjs from "dayjs";
import { CalendarClock, CircleAlert } from "lucide-react";
import { Badge } from "@/components/ui/badge";

/** Shown from 30 days before the date. */
export function ExpiryBadge({ expiresAt, className }: { expiresAt: string; className?: string }) {
  const daysLeft = dayjs(expiresAt).startOf("day").diff(dayjs().startOf("day"), "day");
  if (daysLeft > 30) return null;

  const label =
    daysLeft < 0
      ? "Expired"
      : daysLeft === 0
        ? "Expires today"
        : `Expires in ${daysLeft} day${daysLeft === 1 ? "" : "s"}`;
  return (
    <Badge variant={daysLeft <= 7 ? "destructive" : "warning"} className={className}>
      {daysLeft < 0 ? <CircleAlert /> : <CalendarClock />}
      {label}
    </Badge>
  );
}
