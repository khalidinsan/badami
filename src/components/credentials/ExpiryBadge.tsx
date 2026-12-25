import { Badge } from "@/components/ui/badge";
import dayjs from "dayjs";

interface ExpiryBadgeProps {
  expiresAt: string;
}

export function ExpiryBadge({ expiresAt }: ExpiryBadgeProps) {
  const daysLeft = dayjs(expiresAt).startOf("day").diff(dayjs().startOf("day"), "day");
  const label = daysLeft === 0 ? "Expires today" : `Expires in ${daysLeft}d`;

  if (daysLeft < 0) {
    return (
      <Badge variant="destructive" className="text-[10px] px-1.5 py-0">
        Expired
      </Badge>
    );
  }

  if (daysLeft <= 7) {
    return (
      <Badge
        variant="outline"
        className="text-[10px] px-1.5 py-0 border-red-400/40 text-red-500"
      >
        {label}
      </Badge>
    );
  }

  if (daysLeft <= 30) {
    return (
      <Badge
        variant="outline"
        className="text-[10px] px-1.5 py-0 border-amber-400/40 text-amber-500"
      >
        {label}
      </Badge>
    );
  }

  return null;
}
