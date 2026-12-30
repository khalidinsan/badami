import { useState, useEffect, useCallback, useRef, type ComponentProps } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Collapse, EASE_OUT } from "@/components/ui/motion";
import { Tip } from "@/components/ui/tooltip";
import { TaskItem } from "./TaskItem";
import { SortableTaskItem } from "./SortableTaskItem";
import {
  DndContext,
  closestCenter,
  PointerSensor,
  useSensor,
  useSensors,
  DragOverlay,
  type DragEndEvent,
  type DragStartEvent,
  type DragMoveEvent,
} from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy, arrayMove } from "@dnd-kit/sortable";
import { useTaskStore } from "@/stores/taskStore";
import * as taskQueries from "@/db/queries/tasks";
import { useDataChanged } from "@/lib/dataEvents";
import { toastError } from "@/lib/errors";
import { nextStatus } from "./TaskCheckbox";
import { TaskContextMenu, TaskMenuButton, type TaskMenuOptions } from "./TaskMenu";
import type { TaskRow } from "@/types/db";
import type { TaskStatus } from "@/types/task";

/** Longer lists change at once instead of sliding */
const MAX_SLIDING = 100;
/** A button that shows when its row is pointed at or focused */
const QUIET = "opacity-0 focus-visible:opacity-100 group-hover:opacity-100";

interface TaskTreeProps {
  tasks: TaskRow[];
  selectedTaskId: string | null;
  onSelectTask: (id: string) => void;
  /** Which shortcuts work on the rows of this page */
  menuKeys: TaskMenuOptions["keys"];
  /** Tasks picked for bulk actions. Applies to the top level only. */
  pickedIds?: Set<string>;
  onTogglePick?: (id: string) => void;
  /** Finished tasks that are about to leave the list */
  leavingIds?: Set<string>;
  /** These tasks are the steps of another one */
  areSteps?: boolean;
  /** A task was dropped on another project */
  onMoveToProject?: (taskId: string, projectId: string | null) => void;
  onDragTaskStart?: (taskId: string) => void;
  onDragTaskEnd?: () => void;
  onDragHoverChange?: (id: string | null) => void;
}

/** Whether only a few rows came or went. A whole new list appears at once. */
function useFewChanges(tasks: TaskRow[]): boolean {
  const seen = useRef({ tasks, few: false });
  if (seen.current.tasks !== tasks) {
    const before = new Set(seen.current.tasks.map((t) => t.id));
    const added = tasks.filter((t) => !before.has(t.id)).length;
    const removed = before.size - (tasks.length - added);
    seen.current = { tasks, few: added + removed <= 5 };
  }
  return seen.current.few;
}

const ROW = {
  hidden: { opacity: 0, height: 0, overflow: "hidden" },
  gone: (few: boolean) =>
    few
      ? {
          opacity: 0,
          height: 0,
          overflow: "hidden",
          transition: { opacity: { duration: 0.1 }, height: { delay: 0.08, duration: 0.2, ease: EASE_OUT } },
        }
      : { opacity: 0, transition: { duration: 0 } },
};

export function TaskTree({
  tasks,
  selectedTaskId,
  onSelectTask,
  menuKeys,
  pickedIds,
  onTogglePick,
  leavingIds,
  areSteps = false,
  onMoveToProject,
  onDragTaskStart,
  onDragTaskEnd,
  onDragHoverChange,
}: TaskTreeProps) {
  const taskLabels = useTaskStore((s) => s.taskLabels);
  const subtaskProgress = useTaskStore((s) => s.subtaskProgress);
  const sortBy = useTaskStore((s) => s.sortBy);
  const { loadTaskMeta, setStatus, toggleStar, createTask, reorderTasks } = useTaskStore.getState();
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [childrenMap, setChildrenMap] = useState<Map<string, TaskRow[]>>(new Map());
  const [addingSubtaskFor, setAddingSubtaskFor] = useState<string | null>(null);
  const [newSubtaskTitle, setNewSubtaskTitle] = useState("");
  const [savingSubtask, setSavingSubtask] = useState(false);
  const [activeDragTask, setActiveDragTask] = useState<TaskRow | null>(null);

  // Local copy, so a change shows at once for tasks that are not in the store
  const [localTasks, setLocalTasks] = useState<TaskRow[]>(tasks);
  useEffect(() => {
    setLocalTasks(tasks);
  }, [tasks]);
  const few = useFewChanges(localTasks);
  // Dropped on another project, the row doesn't fly back first
  const [isOverProject, setIsOverProject] = useState(false);

  // Labels, and progress, which also tells which tasks can be expanded
  useEffect(() => loadTaskMeta(tasks.map((t) => t.id)), [tasks, loadTaskMeta]);

  const childrenLoadId = useRef(0);
  const loadChildren = useCallback(async (parentIds: string[]) => {
    if (parentIds.length === 0) return;
    const id = ++childrenLoadId.current;
    try {
      const loaded = await Promise.all(
        parentIds.map(async (parentId) => [parentId, await taskQueries.getSubtasks(parentId)] as const),
      );
      // A newer load covers every expanded task, so this one can be dropped.
      if (id === childrenLoadId.current) setChildrenMap(new Map(loaded));
    } catch (err) {
      if (id === childrenLoadId.current) {
        toastError("Couldn't load the steps", err, () => void loadChildren(parentIds));
      }
    }
  }, []);

  // Runs when a task is expanded or collapsed
  useEffect(() => void loadChildren([...expandedIds]), [expandedIds, loadChildren]);
  useDataChanged(["tasks"], () => void loadChildren([...expandedIds]));

  const changeStatus = async (id: string, status: TaskStatus) => {
    const before = localTasks.find((t) => t.id === id);
    if (!before) return;
    const show = (task: TaskRow) => setLocalTasks((prev) => prev.map((t) => (t.id === id ? task : t)));
    show({ ...before, status });
    if (!(await setStatus(id, status))) show(before);
  };

  const handleToggle = (id: string) => {
    const task = localTasks.find((t) => t.id === id);
    if (task) void changeStatus(id, nextStatus(task.status as TaskStatus));
  };

  const setExpanded = (id: string, expanded: boolean) =>
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (expanded) next.add(id);
      else next.delete(id);
      return next;
    });

  const toggleExpand = (id: string) => setExpanded(id, !expandedIds.has(id));

  const handleAddSubtask = async (parent: TaskRow) => {
    const title = newSubtaskTitle.trim();
    if (!title || savingSubtask) return;
    setSavingSubtask(true);
    try {
      await createTask({
        title,
        parent_id: parent.id,
        project_id: parent.project_id,
        depth: parent.depth + 1,
      });
      // The field stays for the next step
      setNewSubtaskTitle("");
      setExpanded(parent.id, true);
    } catch {
      // The store told the user. The title stays, so they can try again.
    } finally {
      setSavingSubtask(false);
    }
  };

  // Track pointer position so we can detect sidebar drops via elementFromPoint
  const lastPointerRef = useRef({ x: 0, y: 0 });
  useEffect(() => {
    const track = (e: PointerEvent) => {
      lastPointerRef.current = { x: e.clientX, y: e.clientY };
    };
    document.addEventListener("pointermove", track);
    return () => document.removeEventListener("pointermove", track);
  }, []);

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 5 },
    }),
  );

  const handleDragStart = useCallback(
    (event: DragStartEvent) => {
      const task = localTasks.find((t) => t.id === event.active.id);
      setActiveDragTask(task ?? null);
      onDragTaskStart?.(event.active.id as string);
    },
    [onDragTaskStart, localTasks],
  );

  // Update hover indicator during drag
  const handleDragMove = useCallback(
    (_event: DragMoveEvent) => {
      if (!onDragHoverChange) return;
      const { x, y } = lastPointerRef.current;
      const elements = document.elementsFromPoint(x, y);
      const sidebarZone = elements.find((el) => el.hasAttribute("data-droppable-project"));
      const groupZone = elements.find((el) => el.hasAttribute("data-droppable-group"));
      setIsOverProject(!!sidebarZone);
      if (sidebarZone) {
        onDragHoverChange(sidebarZone.getAttribute("data-droppable-project"));
        return;
      }
      onDragHoverChange(groupZone?.getAttribute("data-droppable-group") ?? null);
    },
    [onDragHoverChange],
  );

  const handleDragEnd = useCallback(
    async (event: DragEndEvent) => {
      onDragTaskEnd?.();
      onDragHoverChange?.(null);
      setActiveDragTask(null);
      const { active, over } = event;

      // elementsFromPoint (plural) — pierces DragOverlay to reach elements underneath
      const { x, y } = lastPointerRef.current;
      const elements = document.elementsFromPoint(x, y);

      // 1. Sidebar project drop zones
      const sidebarZone = elements.find((el) => el.hasAttribute("data-droppable-project"));
      if (sidebarZone && onMoveToProject) {
        const rawId = sidebarZone.getAttribute("data-droppable-project");
        const projectId = rawId === "__inbox__" ? null : rawId;
        await onMoveToProject(active.id as string, projectId ?? null);
        return;
      }

      // 2. Cross-group drop — pointer landed on a different project group
      const groupZone = elements.find((el) => el.hasAttribute("data-droppable-group"));
      if (groupZone && onMoveToProject) {
        const rawId = groupZone.getAttribute("data-droppable-group");
        const targetProjectId = rawId === "__none__" ? null : rawId;
        const activeTask = localTasks.find((t) => t.id === active.id);
        if (activeTask && targetProjectId !== (activeTask.project_id ?? null)) {
          await onMoveToProject(active.id as string, targetProjectId);
          return;
        }
      }

      // 3. Normal reorder within same group
      if (!over || active.id === over.id) return;
      const oldIndex = localTasks.findIndex((t) => t.id === active.id);
      const newIndex = localTasks.findIndex((t) => t.id === over.id);
      if (oldIndex === -1 || newIndex === -1) return;

      const reordered = arrayMove(localTasks, oldIndex, newIndex);
      setLocalTasks(reordered);

      const updates = reordered.map((t, i) => ({ id: t.id, sort_order: i }));
      if (!(await reorderTasks(updates))) setLocalTasks(localTasks);
    },
    [localTasks, reorderTasks, onMoveToProject, onDragTaskEnd, onDragHoverChange],
  );

  const isManualSort = sortBy === "manual";

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragStart={handleDragStart}
      onDragMove={handleDragMove}
      onDragEnd={handleDragEnd}
      onDragCancel={() => {
        onDragTaskEnd?.();
        onDragHoverChange?.(null);
        setActiveDragTask(null);
      }}
    >
      <SortableContext
        items={localTasks.map((t) => t.id)}
        strategy={verticalListSortingStrategy}
        disabled={!isManualSort}
      >
        <div className="space-y-0.5">
          <AnimatePresence initial={false} custom={few}>
            {localTasks.map((task, index) => {
              const isExpanded = expandedIds.has(task.id);
              const children = childrenMap.get(task.id);
              const slides = localTasks.length <= MAX_SLIDING;
              const isAdding = addingSubtaskFor === task.id;
              const menu: TaskMenuOptions = {
                task,
                keys: menuKeys,
                onOpen: () => onSelectTask(task.id),
                onAddStep: () => {
                  setAddingSubtaskFor(task.id);
                  setNewSubtaskTitle("");
                },
                position: areSteps ? `Step ${index + 1} of ${localTasks.length}` : undefined,
                selection: onTogglePick && {
                  selected: !!pickedIds?.has(task.id),
                  toggle: () => onTogglePick(task.id),
                },
              };
              const item: ComponentProps<typeof TaskItem> = {
                task,
                labels: taskLabels.get(task.id),
                depth: task.depth,
                hasChildren: subtaskProgress.has(task.id),
                expanded: isExpanded,
                selected: selectedTaskId === task.id,
                subtaskProgress: subtaskProgress.get(task.id),
                onToggle: handleToggle,
                onToggleStar: toggleStar,
                onClick: onSelectTask,
                onToggleSelect: onTogglePick,
                picked: pickedIds?.has(task.id),
                onExpand: toggleExpand,
              };
              const buttons = (
                <span className="flex shrink-0 items-center pr-1">
                  {task.depth < 2 && (
                    <Tip label="Add a step">
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        className={QUIET}
                        onClick={() => {
                          setAddingSubtaskFor(isAdding ? null : task.id);
                          setNewSubtaskTitle("");
                        }}
                        aria-label="Add a step"
                      >
                        <Plus className="size-3.5" />
                      </Button>
                    </Tip>
                  )}
                  <TaskMenuButton {...menu} className={QUIET} />
                </span>
              );

              return (
                <motion.div
                  key={task.id}
                  layout={slides ? "position" : false}
                  // Only when rows come or go. Dragging moves the rows itself.
                  layoutDependency={localTasks.length}
                  variants={ROW}
                  initial={slides && few ? "hidden" : false}
                  animate={{
                    opacity: leavingIds?.has(task.id) ? 0 : 1,
                    height: "auto",
                    transitionEnd: { overflow: "visible" },
                  }}
                  exit="gone"
                  custom={few}
                  transition={{
                    layout: { type: "spring", stiffness: 420, damping: 34 },
                    height: { duration: 0.26, ease: EASE_OUT },
                    opacity: { duration: 0.2, delay: leavingIds?.has(task.id) ? 0.5 : 0 },
                  }}
                >
                  <TaskContextMenu {...menu}>
                    {isManualSort ? (
                      <div>
                        <SortableTaskItem {...item}>{buttons}</SortableTaskItem>
                      </div>
                    ) : (
                      <div className="group relative flex items-center">
                        <div className="min-w-0 flex-1">
                          <TaskItem {...item} />
                        </div>
                        {buttons}
                      </div>
                    )}
                  </TaskContextMenu>

                  {/* Inline field for a new step */}
                  <Collapse open={isAdding}>
                    <div className="ml-12 flex items-center gap-2 pt-1 pr-2 pb-2">
                      <Input
                        autoFocus
                        value={newSubtaskTitle}
                        onChange={(e) => setNewSubtaskTitle(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !e.nativeEvent.isComposing) void handleAddSubtask(task);
                          if (e.key === "Escape") {
                            e.preventDefault();
                            setAddingSubtaskFor(null);
                          }
                        }}
                        placeholder="What is the next step?"
                        aria-label="Step title"
                        className="text-[13px]"
                      />
                      <Button
                        variant="secondary"
                        loading={savingSubtask}
                        onClick={() => {
                          if (newSubtaskTitle.trim()) void handleAddSubtask(task);
                          else setAddingSubtaskFor(null);
                        }}
                      >
                        {savingSubtask ? "Adding" : newSubtaskTitle.trim() ? "Add" : "Cancel"}
                      </Button>
                    </div>
                  </Collapse>

                  {/* Children */}
                  <Collapse open={isExpanded && !!children?.length}>
                    {children && (
                      <TaskTree
                        tasks={children}
                        areSteps
                        menuKeys={menuKeys}
                        selectedTaskId={selectedTaskId}
                        onSelectTask={onSelectTask}
                        onMoveToProject={onMoveToProject}
                      />
                    )}
                  </Collapse>
                </motion.div>
              );
            })}
          </AnimatePresence>
        </div>
      </SortableContext>

      {/* DragOverlay portals to document.body — bypasses sidebar stacking context */}
      <DragOverlay dropAnimation={isOverProject ? null : { duration: 260, easing: "cubic-bezier(0.16, 1, 0.3, 1)" }}>
        {activeDragTask ? (
          <div className="elev-pop rounded-xl bg-card ring-1 ring-primary">
            <TaskItem
              task={activeDragTask}
              labels={taskLabels.get(activeDragTask.id)}
              depth={activeDragTask.depth}
              hasChildren={false}
              expanded={false}
              selected={false}
              onToggle={() => {}}
              onClick={() => {}}
            />
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}
