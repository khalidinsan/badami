import tile from "@/assets/logo-tile.webp";
import { cn } from "@/lib/utils";

/** The Badami app icon, and its name when there is room for it. */
export function AppLogo({
  name = false,
  className,
  tileClassName,
}: {
  name?: boolean;
  className?: string;
  tileClassName?: string;
}) {
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-2.5", className)}>
      <img
        src={tile}
        alt={name ? "" : "Badami"}
        draggable={false}
        className={cn("size-[38px] shrink-0 select-none", tileClassName)}
      />
      {name && <span className="truncate font-display text-xl font-bold">badami</span>}
    </span>
  );
}
