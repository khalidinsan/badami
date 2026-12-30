import { useId, useMemo } from "react";
import dayjs from "dayjs";
import { motion } from "framer-motion";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { CalendarEventData } from "@/db/queries/planning";
import { useToday } from "@/hooks/useToday";
import { cn } from "@/lib/utils";
import { SETTLE } from "./TaskDone";

interface WeekStripProps {
  selectedDate: string;
  /** Tasks of this week. Other dates are ignored. */
  events: CalendarEventData[];
  onSelect: (date: string) => void;
  className?: string;
}

/** The week of the selected day. The bars compare how many tasks each day has. */
export function WeekStrip({ selectedDate, events, onSelect, className }: WeekStripProps) {
  const pillId = useId();
  const today = useToday();
  const selected = dayjs(selectedDate);

  const days = useMemo(() => {
    const start = dayjs(selectedDate).startOf("week");
    const week = Array.from({ length: 7 }, (_, i) => {
      const day = start.add(i, "day");
      return { day, date: day.format("YYYY-MM-DD"), total: 0, done: 0 };
    });
    for (const event of events) {
      const day = week.find((d) => d.date === event.date);
      if (!day) continue;
      day.total++;
      if (event.isDone) day.done++;
    }
    return week;
  }, [selectedDate, events]);
  const most = Math.max(1, ...days.map((d) => d.total));

  const moveWeek = (by: number) => onSelect(selected.add(by, "week").format("YYYY-MM-DD"));

  return (
    <section aria-label="Week" className={cn("surface-card p-3", className)}>
      <div className="flex items-center gap-1 pb-2 pl-2">
        <h2 className="flex-1 truncate font-display text-[15px] font-semibold">
          {selected.format("MMMM YYYY")}
        </h2>
        {selectedDate !== today && (
          <Button size="sm" variant="ghost" className="h-7 text-blue-ink" onClick={() => onSelect(today)}>
            Today
          </Button>
        )}
        <Button size="icon-sm" variant="ghost" aria-label="Previous week" onClick={() => moveWeek(-1)}>
          <ChevronLeft />
        </Button>
        <Button size="icon-sm" variant="ghost" aria-label="Next week" onClick={() => moveWeek(1)}>
          <ChevronRight />
        </Button>
      </div>
      <div className="grid grid-cols-7 gap-1">
        {days.map(({ day, date, total, done }) => {
          const isSelected = date === selectedDate;
          const load =
            total === 0 ? "nothing planned" : `${total} ${total === 1 ? "task" : "tasks"}, ${done} done`;
          return (
            <button
              key={date}
              type="button"
              aria-pressed={isSelected}
              aria-current={date === today ? "date" : undefined}
              aria-label={`${day.format("dddd, MMMM D")}, ${load}`}
              title={load}
              onClick={() => onSelect(date)}
              className={cn(
                "relative flex flex-col items-center rounded-xl py-2.5 outline-none transition-[background-color,transform] duration-150 active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-ring",
                isSelected ? "text-white" : "hover:bg-well",
                !isSelected && date === today && "text-blue-ink",
              )}
            >
              {isSelected && (
                <motion.span
                  layoutId={pillId}
                  transition={SETTLE}
                  className="bg-lead elev-blue absolute inset-0 rounded-xl"
                />
              )}
              <span
                className={cn(
                  "relative text-[11px] font-semibold",
                  !isSelected && date !== today && "text-muted-foreground",
                )}
              >
                {day.format("ddd")}
              </span>
              <span className="relative font-display text-[17px] leading-6 font-semibold tabular-nums">
                {day.date()}
              </span>
              <span
                className={cn(
                  "relative mt-1 h-1 w-6 overflow-hidden rounded-full",
                  isSelected ? "bg-white/30" : "bg-track",
                )}
              >
                <motion.span
                  className={cn("block h-full origin-left rounded-full", isSelected ? "bg-white" : "bg-primary")}
                  initial={false}
                  animate={{ scaleX: total / most }}
                  transition={SETTLE}
                />
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
