import { useMemo, useRef, useEffect, useState } from "react";
import FullCalendar from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/daygrid";
import timeGridPlugin from "@fullcalendar/timegrid";
import interactionPlugin from "@fullcalendar/interaction";
import type { DateClickArg } from "@fullcalendar/interaction";
import type { EventContentArg, EventDropArg, DatesSetArg, EventInput, MoreLinkArg } from "@fullcalendar/core";
import { CalendarDays } from "lucide-react";
import { projectHex } from "@/components/projects/ProjectDot";
import { TaskContextMenu, type TaskMenuOptions } from "@/components/tasks/TaskMenu";
import { CloseButton } from "@/components/ui/dialog";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverRow,
  PopoverRows,
  PopoverSeparator,
} from "@/components/ui/popover";
import type { CalendarEventData } from "@/db/queries/planning";
import { useAllProjects } from "@/hooks/useTasks";
import { requestStep } from "@/lib/taskChanges";
import { cn } from "@/lib/utils";
import dayjs from "dayjs";

interface CalendarViewProps {
  selectedDate: string | null;
  calendarEvents: CalendarEventData[];
  onDateClick: (date: string) => void;
  onOpenTask: (taskId: string) => void;
  /** Resolves to false when the move failed. Events can't be dragged without it. */
  onEventDrop?: (taskId: string, newDate: string) => Promise<boolean>;
  onRangeChange?: (start: string, end: string) => void;
}

export function CalendarView({
  selectedDate,
  calendarEvents,
  onDateClick,
  onOpenTask,
  onEventDrop,
  onRangeChange,
}: CalendarViewProps) {
  const calRef = useRef<FullCalendar>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const projects = useAllProjects();
  const colors = useMemo(() => new Map(projects.map((p) => [p.id, projectHex(p.color)])), [projects]);
  /** The day whose tasks don't fit, and where its "+4 more" is */
  const [more, setMore] = useState<{ date: string; rect: DOMRect } | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);

  // Re-layout FullCalendar whenever its container resizes (e.g. sidebar toggle)
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      calRef.current?.getApi().updateSize();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const colorOf = (event: CalendarEventData) =>
    (event.task.project_id && colors.get(event.task.project_id)) || "var(--color-primary)";

  const events = useMemo(() => {
    const fcEvents: EventInput[] = calendarEvents.map((e) => ({
      id: e.id,
      start: e.date,
      title: e.title,
      extendedProps: { data: e },
      backgroundColor: e.isDone ? "var(--color-track)" : `color-mix(in srgb, ${colorOf(e)} 14%, transparent)`,
      borderColor: "transparent",
      textColor: e.isDone ? "var(--color-ink-2)" : "var(--color-foreground)",
      classNames: e.isDone ? ["fc-event-done"] : [],
    }));

    // Selected date highlight
    if (selectedDate) {
      fcEvents.push({
        id: "__selected__",
        start: selectedDate,
        allDay: true,
        display: "background",
        editable: false,
        title: "",
        backgroundColor: "color-mix(in srgb, var(--color-primary) 10%, transparent)",
        classNames: ["fc-event-selected-bg"],
      });
    }

    return fcEvents;
  }, [calendarEvents, selectedDate, colors]); // eslint-disable-line react-hooks/exhaustive-deps

  const menuOf = ({ task, date }: CalendarEventData): TaskMenuOptions => ({
    task,
    keys: "none",
    onOpen: () => onOpenTask(task.id),
    onAddStep: () => {
      requestStep(task.id);
      onOpenTask(task.id);
    },
    extra: { label: "Show this day", icon: CalendarDays, onSelect: () => onDateClick(date) },
  });

  const renderEvent = ({ event }: EventContentArg) => {
    const data = event.extendedProps.data as CalendarEventData | undefined;
    if (!data) return null;
    return (
      <TaskContextMenu {...menuOf(data)}>
        <div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
          <span aria-hidden className="h-3 w-[3px] shrink-0 rounded-full" style={{ backgroundColor: colorOf(data) }} />
          {data.task.due_time && (
            <span className="shrink-0 tabular-nums opacity-70">{data.task.due_time.slice(0, 5)}</span>
          )}
          <span className="fc-event-title min-w-0 truncate">{data.title}</span>
        </div>
      </TaskContextMenu>
    );
  };

  const handleDateClick = (arg: DateClickArg) => {
    // In the week view `dateStr` has a time too
    onDateClick(dayjs(arg.date).format("YYYY-MM-DD"));
  };

  const handleMore = (arg: MoreLinkArg) => {
    const link = (arg.jsEvent.target as HTMLElement).closest(".fc-daygrid-more-link, .fc-timegrid-more-link");
    setMore({
      date: dayjs(arg.date).format("YYYY-MM-DD"),
      rect: (link ?? (arg.jsEvent.target as HTMLElement)).getBoundingClientRect(),
    });
    setMoreOpen(true);
    // FullCalendar opens its own popover unless it gets something back. Its type leaves that out.
    return true as unknown as string;
  };

  const handleEventDrop = async (info: EventDropArg) => {
    if (!onEventDrop || !info.event.start) return;
    const newDate = dayjs(info.event.start).format("YYYY-MM-DD");
    if (!(await onEventDrop(info.event.id, newDate))) info.revert();
  };

  const handleDatesSet = (arg: DatesSetArg) => {
    if (!onRangeChange) return;
    // arg.startStr / endStr are ISO dates for the actual visible range
    // (includes leading/trailing days from adjacent months)
    const start = dayjs(arg.start).format("YYYY-MM-DD");
    // arg.end is exclusive — subtract 1 day to get the last visible date
    const end = dayjs(arg.end).subtract(1, "day").format("YYYY-MM-DD");
    onRangeChange(start, end);
  };

  const moreEvents = more ? calendarEvents.filter((e) => e.date === more.date) : [];
  const leaveMore = (action: () => void) => {
    setMoreOpen(false);
    action();
  };

  return (
    <div ref={containerRef} className="planning-calendar h-full min-h-96">
      <FullCalendar
        ref={calRef}
        plugins={[dayGridPlugin, timeGridPlugin, interactionPlugin]}
        initialView="dayGridMonth"
        initialDate={selectedDate ?? undefined}
        buttonText={{ today: "Today", month: "Month", week: "Week" }}
        dateClick={handleDateClick}
        // Doesn't click the day as well: FullCalendar leaves out what is on an event
        eventClick={({ event }) => onOpenTask(event.id)}
        eventContent={renderEvent}
        eventInteractive
        moreLinkClick={handleMore}
        events={events}
        editable={!!onEventDrop}
        eventDrop={handleEventDrop}
        datesSet={handleDatesSet}
        headerToolbar={{
          left: "prev,next today",
          center: "title",
          right: "dayGridMonth,timeGridWeek",
        }}
        height="100%"
        expandRows={true}
        fixedWeekCount={false}
        dayMaxEvents
        selectable={false}
      />

      <Popover open={moreOpen} onOpenChange={setMoreOpen}>
        {more && <PopoverAnchor virtualRef={{ current: { getBoundingClientRect: () => more.rect } }} />}
        {more && (
          <PopoverContent side="right" align="start" className="flex w-72 flex-col overflow-hidden p-1.5">
            <div className="flex shrink-0 items-start justify-between gap-2 pt-2 pr-1.5 pb-2 pl-2.5">
              <div>
                <p className="font-display text-[15px] leading-5 font-semibold">{dayjs(more.date).format("dddd")}</p>
                <p className="text-xs text-muted-foreground">
                  {dayjs(more.date).format("MMMM D")}, {moreEvents.length} {moreEvents.length === 1 ? "task" : "tasks"}
                </p>
              </div>
              <CloseButton onClick={() => setMoreOpen(false)} />
            </div>
            <div className="min-h-0 overflow-y-auto">
              <PopoverRows>
                {moreEvents.map((e) => (
                  <TaskContextMenu key={e.id} {...menuOf(e)}>
                    <PopoverRow
                      icon={
                        <span
                          className="h-[18px] w-[3px] shrink-0 rounded-full"
                          style={{ backgroundColor: colorOf(e) }}
                        />
                      }
                      onClick={() => leaveMore(() => onOpenTask(e.id))}
                    >
                      <span className="flex items-center gap-2">
                        <span
                          className={cn("min-w-0 flex-1 truncate", e.isDone && "text-muted-foreground line-through")}
                        >
                          {e.title}
                        </span>
                        {e.task.due_time && (
                          <span className="text-xs font-normal text-muted-foreground tabular-nums">
                            {e.task.due_time.slice(0, 5)}
                          </span>
                        )}
                      </span>
                    </PopoverRow>
                  </TaskContextMenu>
                ))}
                <PopoverSeparator />
                <PopoverRow icon={CalendarDays} onClick={() => leaveMore(() => onDateClick(more.date))}>
                  Open this day
                </PopoverRow>
              </PopoverRows>
            </div>
          </PopoverContent>
        )}
      </Popover>
    </div>
  );
}
