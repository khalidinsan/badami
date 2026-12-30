import { createFileRoute } from "@tanstack/react-router";
import { useState, useCallback, useEffect, useMemo } from "react";
import dayjs from "dayjs";
import { AnimatePresence, motion } from "framer-motion";
import { CalendarCheck, CalendarDays, List } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { Segmented } from "@/components/ui/segmented";
import { usePlanning } from "@/hooks/usePlanning";
import { useActiveProjects } from "@/hooks/useTasks";
import { useToday } from "@/hooks/useToday";
import { CalendarView } from "@/components/planning/CalendarView";
import { AgendaView } from "@/components/planning/AgendaView";
import { DayLoad } from "@/components/planning/DayLoad";
import { FailedStrip } from "@/components/planning/FailedStrip";
import { DayPlan } from "@/components/planning/DayPlan";
import { TaskPool } from "@/components/planning/TaskPool";
import { WeekStrip } from "@/components/planning/WeekStrip";
import { TaskDetailDrawer } from "@/components/tasks/TaskDetailDrawer";
import { EASE_LEAVE, EASE_OUT } from "@/components/ui/motion";
import { useShowing } from "@/lib/currentView";

export const Route = createFileRoute("/planning/")({ component: () => null });

type PlanningViewMode = "day" | "calendar" | "agenda";

const VIEWS: { value: PlanningViewMode; label: React.ReactNode }[] = [
  {
    value: "day",
    label: (
      <>
        <CalendarCheck className="size-3.5" /> Day
      </>
    ),
  },
  {
    value: "calendar",
    label: (
      <>
        <CalendarDays className="size-3.5" /> Calendar
      </>
    ),
  },
  {
    value: "agenda",
    label: (
      <>
        <List className="size-3.5" /> Agenda
      </>
    ),
  },
];

export function PlanningPage() {
  const {
    tasks,
    pool,
    selectedDate,
    calendarEvents,
    errors,
    load,
    selectDate,
    setCalendarRange,
    scheduleTask,
  } = usePlanning();
  const today = useToday();
  const projects = useActiveProjects();
  const projectNames = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects]);

  const [view, setView] = useState<PlanningViewMode>("day");
  const [panelOpen, setPanelOpen] = useState(false);
  const [noteText, setNoteText] = useState("");
  const [openTaskId, setOpenTaskId] = useState<string | null>(null);

  const dayShown = view === "day" || panelOpen;
  useShowing(dayShown ? { kind: "day", title: selectedDate } : null);

  useEffect(() => {
    void load("pool");
  }, [load]);

  // The calendar asks for the range it shows by itself.
  const weekStart = dayjs(selectedDate).startOf("week").format("YYYY-MM-DD");
  useEffect(() => {
    if (view !== "day") return;
    void setCalendarRange(weekStart, dayjs(weekStart).add(6, "day").format("YYYY-MM-DD"));
  }, [view, weekStart, setCalendarRange]);

  const handleDateClick = useCallback(
    (date: string) => {
      void selectDate(date);
      setPanelOpen(true);
    },
    [selectDate],
  );

  const taskPool = (
    <TaskPool
      tasks={pool}
      failed={!!errors.pool}
      projectNames={projectNames}
      onOpen={setOpenTaskId}
      onAddTask={(taskId) => void scheduleTask(taskId, selectedDate)}
    />
  );
  const dayPlan = {
    projectNames,
    note: noteText,
    onNoteChange: setNoteText,
    onOpenTask: setOpenTaskId,
  };

  return (
    <div className="@container flex h-full flex-col">
      <PageHeader
        title="Planning"
        subtitle={dayjs(dayShown ? selectedDate : today).format("dddd, MMMM D, YYYY")}
        actions={<Segmented label="View" value={view} onChange={setView} options={VIEWS} />}
      />

      <FailedStrip
        errors={errors}
        load={load}
        names={{
          ...(dayShown && { tasks: "this day", pool: "the tasks without a day" }),
          // The agenda says it in its own place
          ...(view !== "agenda" && {
            calendarEvents: view === "day" ? "the week" : "the calendar",
          }),
        }}
      />

      {view === "day" ? (
        <div className="motion-page min-h-0 flex-1 overflow-y-auto px-6 pt-1 pb-24">
          <div className="grid grid-cols-1 gap-4 @4xl:grid-cols-[minmax(0,1fr)_minmax(320px,380px)]">
            <DayPlan {...dayPlan} />
            {/* Stacked, the week comes first: it is how to get to another day */}
            <div className="flex min-w-0 flex-col gap-4 @max-4xl:contents">
              <WeekStrip
                className="@max-4xl:order-first"
                selectedDate={selectedDate}
                events={calendarEvents ?? []}
                onSelect={(date) => void selectDate(date)}
              />
              <DayLoad tasks={tasks} failed={!!errors.tasks} />
              {taskPool}
            </div>
          </div>
        </div>
      ) : (
        <div className="relative flex min-h-0 flex-1">
          {view === "calendar" ? (
            <div className="motion-page min-w-0 flex-1 px-6 pt-1 pb-24">
              <div className="surface-card h-full overflow-y-auto p-4">
                <CalendarView
                  selectedDate={panelOpen ? selectedDate : null}
                  calendarEvents={calendarEvents ?? []}
                  onDateClick={handleDateClick}
                  onOpenTask={setOpenTaskId}
                  onEventDrop={scheduleTask}
                  onRangeChange={setCalendarRange}
                />
              </div>
            </div>
          ) : (
            <div className="motion-page min-w-0 flex-1 overflow-y-auto px-6 pt-1 pb-24">
              <AgendaView onSelectDate={handleDateClick} onSelectTask={setOpenTaskId} />
            </div>
          )}

          {/* The clicked day: beside the view, or over it when there is little room */}
          <AnimatePresence initial={false}>
            {panelOpen && (
              <motion.aside
                key="day"
                initial={{ opacity: 0, x: 24 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: 24, transition: { duration: 0.2, ease: EASE_LEAVE } }}
                transition={{ duration: 0.44, ease: EASE_OUT, opacity: { duration: 0.16 } }}
                className="elev-pop absolute inset-y-0 right-3 z-20 w-88 space-y-4 overflow-y-auto rounded-3xl bg-background p-3 pb-24 @4xl:static @4xl:-ml-4 @4xl:w-96 @4xl:shrink-0 @4xl:rounded-none @4xl:bg-transparent @4xl:pt-1 @4xl:pr-6 @4xl:pl-2 @4xl:shadow-none"
              >
                <DayPlan {...dayPlan} onClose={() => setPanelOpen(false)} />
                {taskPool}
              </motion.aside>
            )}
          </AnimatePresence>
        </div>
      )}

      {openTaskId && <TaskDetailDrawer taskId={openTaskId} onClose={() => setOpenTaskId(null)} />}
    </div>
  );
}
