import { createFileRoute } from "@tanstack/react-router";
import { useState, useCallback, useEffect } from "react";
import { AlertCircle, Plus, CalendarDays, X, List } from "lucide-react";
import { Separator } from "@/components/ui/separator";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ErrorState, LoadingState } from "@/components/ui/view-state";
import { usePlanning } from "@/hooks/usePlanning";
import { CalendarView } from "@/components/planning/CalendarView";
import { AgendaView } from "@/components/planning/AgendaView";
import { DailyTaskList } from "@/components/planning/DailyTaskList";
import { ImportProjectMenu } from "@/components/planning/ImportProjectMenu";
import { TaskPool } from "@/components/planning/TaskPool";
import { TaskDetailDrawer } from "@/components/tasks/TaskDetailDrawer";
import { useShowing } from "@/lib/currentView";
import { today, formatDate } from "@/lib/dateUtils";

export const Route = createFileRoute("/planning/")({ component: () => null });

type PlanningViewMode = "calendar" | "agenda";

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
    createNote,
    setStatus,
    reorderTasks,
  } = usePlanning();

  const [panelOpen, setPanelOpen] = useState(false);
  useShowing(panelOpen ? { kind: "day", title: selectedDate } : null);
  const [noteText, setNoteText] = useState("");
  const [planViewMode, setPlanViewMode] = useState<PlanningViewMode>("calendar");
  const [openTaskId, setOpenTaskId] = useState<string | null>(null);

  useEffect(() => {
    void load("pool");
  }, [load]);

  const handleDateClick = useCallback(
    (date: string) => {
      void selectDate(date);
      setPanelOpen(true);
    },
    [selectDate],
  );

  const handleAddNote = async () => {
    const note = noteText.trim();
    if (!note) return;
    // Cleared first, so a second Enter doesn't add it twice.
    setNoteText("");
    if (!(await createNote(selectedDate, note))) setNoteText((text) => text || note);
  };

  const handleAddTask = (taskId: string) => void scheduleTask(taskId, selectedDate);

  const isToday = selectedDate === today();

  return (
    <div className="relative h-full">
      {/* View mode toggle */}
      <div className="absolute left-5 top-4 z-10">
        <Tabs value={planViewMode} onValueChange={(v) => setPlanViewMode(v as PlanningViewMode)}>
          <TabsList className="h-8">
            <TabsTrigger value="calendar" className="h-6 gap-1 px-2 text-xs">
              <CalendarDays className="h-3 w-3" />
              Calendar
            </TabsTrigger>
            <TabsTrigger value="agenda" className="h-6 gap-1 px-2 text-xs">
              <List className="h-3 w-3" />
              Agenda
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      {/* Full-width Calendar or Agenda */}
      <div className="relative h-full overflow-hidden px-5 pt-14">
        {planViewMode === "calendar" && !!errors.calendarEvents && (
          <div
            role="alert"
            className="absolute bottom-4 left-1/2 z-10 flex -translate-x-1/2 items-center gap-2 rounded-lg border border-border bg-popover px-3 py-2 text-xs shadow-lg"
          >
            <AlertCircle className="h-3.5 w-3.5 text-destructive" />
            Couldn't load the calendar's tasks
            <Button
              size="sm"
              variant="outline"
              className="h-6 px-2 text-xs"
              onClick={() => void load("calendarEvents")}
            >
              Retry
            </Button>
          </div>
        )}
        {planViewMode === "calendar" ? (
          <CalendarView
            selectedDate={panelOpen ? selectedDate : null}
            calendarEvents={calendarEvents ?? []}
            onDateClick={handleDateClick}
            onEventDrop={scheduleTask}
            onRangeChange={setCalendarRange}
          />
        ) : (
          <AgendaView onSelectDate={handleDateClick} onSelectTask={setOpenTaskId} />
        )}
      </div>

      {/* Slide-in daily plan panel — fixed to viewport right edge */}
      <div
        inert={!panelOpen}
        className={`fixed inset-y-0 right-0 z-20 flex w-80 flex-col border-l border-border/60 bg-background shadow-xl transition-transform duration-200 ease-in-out ${
          panelOpen ? "translate-x-0" : "translate-x-full"
        }`}
      >
        {/* Panel Header */}
        <div className="flex shrink-0 items-center justify-between px-4 py-3">
          <div className="flex items-center gap-2">
            <CalendarDays className="h-4 w-4 text-primary" />
            <div>
              <p className="text-sm font-bold">
                {isToday ? "Today" : formatDate(selectedDate)}
              </p>
              {isToday && (
                <p className="text-xs text-muted-foreground">
                  {formatDate(selectedDate)}
                </p>
              )}
            </div>
          </div>
          <div className="flex items-center gap-1">
            <ImportProjectMenu date={selectedDate} />
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              aria-label="Close"
              onClick={() => setPanelOpen(false)}
            >
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>

        <Separator />

        {/* Task list */}
        <div className="flex-1 overflow-auto px-4 py-3">
          {tasks ? (
            <DailyTaskList
              tasks={tasks}
              onSetStatus={(id, status) => void setStatus(id, status)}
              onRemove={(id) => void scheduleTask(id, null)}
              onDropTask={handleAddTask}
              onReorder={(reordered) => void reorderTasks(reordered)}
            />
          ) : errors.tasks ? (
            <ErrorState
              compact
              title="Couldn't load this day"
              error={errors.tasks}
              onRetry={() => void load("tasks")}
            />
          ) : (
            <LoadingState compact />
          )}
        </div>

        <Separator />

        {/* Add note */}
        <div className="shrink-0 px-4 py-3">
          <div className="flex items-center gap-2 rounded-lg border border-border/60 bg-muted/20 px-3 py-2 transition-colors focus-within:border-primary/40 focus-within:bg-background">
            <Plus className="h-3.5 w-3.5 shrink-0 text-muted-foreground/60" />
            <input
              value={noteText}
              onChange={(e) => setNoteText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleAddNote();
              }}
              placeholder="Add a note..."
              className="flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground/40"
            />
          </div>
        </div>

        {/* Task Pool */}
        <div className="shrink-0 border-t border-border/50 px-4 pb-4 pt-3">
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Unscheduled
          </h3>
          <TaskPool
            tasks={pool}
            error={errors.pool}
            onRetry={() => void load("pool")}
            onAddTask={handleAddTask}
          />
        </div>
      </div>

      {openTaskId && (
        <TaskDetailDrawer taskId={openTaskId} onClose={() => setOpenTaskId(null)} />
      )}
    </div>
  );
}
