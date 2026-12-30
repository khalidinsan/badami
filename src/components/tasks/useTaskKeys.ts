import { useTabKeydown } from "@/components/layout/TabActive";
import * as taskQueries from "@/db/queries/tasks";
import { toastError } from "@/lib/errors";
import { askDeleteTasks, toggleFocus } from "@/lib/taskChanges";
import { useTaskStore } from "@/stores/taskStore";
import type { TaskStatus } from "@/types/task";
import { nextStatus } from "./TaskCheckbox";
import { isClosed } from "./taskDisplay";

/** Whether a key press belongs to something that uses letters itself */
export const isTyping = (target: HTMLElement) =>
  target.isContentEditable ||
  !!target.closest("input, textarea, select, [role=menu], [role=listbox], [role=dialog], [role=alertdialog]");

/** D, S, F, and Delete on the task that has the focus. Its title carries `data-task-id`. */
export function useTaskKeys(enabled: boolean) {
  useTabKeydown((e) => {
    if (!enabled || e.defaultPrevented || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
    if (!["d", "s", "f", "Delete", "Backspace"].includes(e.key)) return;
    const target = e.target as HTMLElement;
    const id = target.closest<HTMLElement>("[data-task-id]")?.dataset.taskId;
    if (!id || isTyping(target)) return;
    e.preventDefault();
    const { toggleStar, setStatus } = useTaskStore.getState();
    if (e.key === "s") return void toggleStar(id);
    // Read again: steps are not in the list of the store
    taskQueries
      .getTaskById(id)
      .then(async (task) => {
        if (!task) return;
        if (e.key === "d") await setStatus(id, nextStatus(task.status as TaskStatus));
        else if (e.key !== "f") await askDeleteTasks([task]);
        else if (!isClosed(task)) await toggleFocus(id, { showTimer: true });
      })
      .catch((err) => toastError("Couldn't load the task", err));
  });
}
