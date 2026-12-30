import { useEffect, useState, type ComponentProps } from "react";
import { BarChart3, CalendarDays, Plus } from "lucide-react";
import { Art } from "@/components/ui/art";
import { Button } from "@/components/ui/button";
import { HeroCard } from "@/components/ui/page-header";
import { EmptyState as Empty } from "@/components/ui/view-state";
import * as taskQueries from "@/db/queries/tasks";
import { useAppTabStore } from "@/stores/appTabStore";
import type { TaskFilters } from "@/stores/taskStore";
import { hasPopoverFilters, withoutPopoverFilters } from "./TaskFilters";

/** Every reason for an empty list is the same card */
const EmptyState = (props: ComponentProps<typeof Empty>) => <Empty {...props} className="surface-card" />;

const doneText = (count: number) => (count === 1 ? "1 task done." : `${count} tasks done.`);

function NextSteps() {
  const { openPath } = useAppTabStore.getState();
  return (
    <div className="flex flex-wrap justify-center gap-2.5">
      <Button onClick={() => openPath("/planning")}>
        <CalendarDays />
        Open planning
      </Button>
      <Button variant="outline" onClick={() => openPath("/stats")}>
        <BarChart3 />
        See statistics
      </Button>
    </div>
  );
}

/** Above a list in which every task is done */
export function AllDoneCard({ count }: { count: number }) {
  return (
    <HeroCard
      className="mb-4"
      art={<Art name="alldone" className="size-28" />}
      title="That was the last one"
      description={`${doneText(count)} Nothing is left in this list.`}
      actions={<NextSteps />}
    />
  );
}

/** How many tasks of an empty list are done and hidden. Null until that is known. */
function useHiddenDone(filters: TaskFilters) {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    setCount(null);
    if (!filters.hide_completed) {
      setCount(0);
      return;
    }
    let current = true;
    taskQueries
      .getTasksPage({ ...filters, hide_completed: false, status: "done", parent_id: null }, 1, 0)
      .then(({ total }) => current && setCount(total))
      .catch((err) => {
        console.error("Failed to count the finished tasks", err);
        if (current) setCount(0);
      });
    return () => {
      current = false;
    };
  }, [filters]);
  return count;
}

interface NoTasksProps {
  filters: TaskFilters;
  onFilterChange: (filters: TaskFilters) => void;
  onCreate: (title: string) => void;
  /** Move to the field for a new task */
  onStartTask: () => void;
}

/** The list loaded, and nothing is in it. Says why, and what to do next. */
export function NoTasks({ filters, onFilterChange, onCreate, onStartTask }: NoTasksProps) {
  const hiddenDone = useHiddenDone(filters);
  const search = filters.search?.trim();

  if (search) {
    return (
      <EmptyState
        art="searchempty"
        title={`Nothing matches “${search}”`}
        description={
          hasPopoverFilters(filters) || filters.smart_list || filters.hide_completed
            ? "Only this list and its filters were searched. Search all tasks, or create it."
            : "Check the spelling, or create it as a new task."
        }
        action={
          <div className="flex flex-wrap justify-center gap-2.5 pt-1">
            <Button onClick={() => onCreate(search)}>
              <Plus />
              Create this task
            </Button>
            {hasPopoverFilters(filters) || filters.smart_list || filters.hide_completed ? (
              <Button variant="ghost" onClick={() => onFilterChange({ search: filters.search })}>
                Search all tasks
              </Button>
            ) : (
              <Button variant="ghost" onClick={() => onFilterChange({ ...filters, search: undefined })}>
                Clear search
              </Button>
            )}
          </div>
        }
      />
    );
  }

  // Wait for the count, so the reason doesn't change in front of the user.
  if (hiddenDone === null) return null;

  if (hiddenDone > 0 && !filters.status) {
    return (
      <EmptyState
        art="alldone"
        title="That was the last one"
        description={`${doneText(hiddenDone)} Nothing is left in this list.`}
        action={<NextSteps />}
      />
    );
  }

  if (hasPopoverFilters(filters)) {
    return (
      <EmptyState
        art="searchempty"
        title="No task matches these filters"
        description="Clear the filters to see the other tasks, or add a new one above."
        action={<Button onClick={() => onFilterChange(withoutPopoverFilters(filters))}>Clear filters</Button>}
      />
    );
  }

  if (filters.smart_list === "overdue") {
    return (
      <EmptyState
        art="alldone"
        title="Nothing is overdue"
        description="Tasks show up here when their due date has passed."
      />
    );
  }

  return (
    <EmptyState
      art="calendar"
      title={filters.smart_list ? "Nothing in this list" : "No tasks yet"}
      description="Type a title above and press Enter to add one."
      action={
        <Button onClick={onStartTask}>
          <Plus />
          New task
        </Button>
      }
    />
  );
}
