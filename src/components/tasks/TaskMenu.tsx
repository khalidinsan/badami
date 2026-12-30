import { useEffect, useRef, useState, type ComponentType, type ReactElement, type ReactNode } from "react";
import {
  CalendarDays,
  CalendarX,
  CircleCheck,
  Clock,
  Contrast,
  ExternalLink,
  Flag,
  Folder,
  ListChecks,
  MoreHorizontal,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  SquareCheckBig,
  Star,
  Tag,
  Timer,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { DatePanel, quickDays } from "@/components/ui/date-picker";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { MenuSearch, type MenuAction, type MenuDef } from "@/components/ui/menu";
import { Plate } from "@/components/ui/plate";
import { TimePanel } from "@/components/ui/time-picker";
import { Tip } from "@/components/ui/tooltip";
import { useAllProjects } from "@/hooks/useTasks";
import { today } from "@/lib/dateUtils";
import { toastError } from "@/lib/errors";
import {
  askDeleteTasks,
  changeDue,
  changePriority,
  changeStatus,
  isInFocus,
  moveToProject,
  toggleFocus,
} from "@/lib/taskChanges";
import { cn } from "@/lib/utils";
import { usePomodoroStore } from "@/stores/pomodoroStore";
import { useTaskStore } from "@/stores/taskStore";
import type { LabelRow, ProjectRow, TaskRow } from "@/types/db";
import type { TaskStatus } from "@/types/task";
import { LabelsDialog } from "./LabelsDialog";
import { dayLabel, dueInfo, isClosed, PRIORITIES, STATUSES } from "./taskDisplay";
import { Dot, priorityItems, projectGroups, statusItems } from "./taskOptions";

type Keys = Partial<Record<"done" | "star" | "focus" | "open" | "delete", string>>;

/** Only the shortcuts that work on a row of that place */
const KEYS = {
  tasks: { done: "D", star: "S", focus: "F", open: "↩", delete: "⌫" },
  /** Rows whose title is a button that opens the task */
  row: { open: "↩" },
  /** Space and F work too, but the tiles have no room for them in the small window */
  today: { delete: "⌫" },
  none: {},
} satisfies Record<string, Keys>;

export interface TaskMenuOptions {
  task: TaskRow;
  /** Decides which shortcuts are shown */
  keys: keyof typeof KEYS;
  /** Opens the task. Left out where it is open already. */
  onOpen?: () => void;
  openLabel?: string;
  /** Opens a field for a new step */
  onAddStep?: () => void;
  selection?: { selected: boolean; toggle: () => void };
  /** What only this place can do */
  extra?: MenuAction;
  /** "Step 2 of 3", for a step in a list of steps */
  position?: string;
  /** An open task has its name in sight */
  hideHeader?: boolean;
  onDeleted?: () => void;
  /** Focusing opens the Today window, except in it and where the page shows the timer */
  opensTimer?: boolean;
}

function subtitle(task: TaskRow, project: ProjectRow | undefined, position?: string) {
  if (position) return position;
  const due = dueInfo(task);
  const when =
    task.status === "done" && task.completed_at
      ? `done ${dayLabel(task.completed_at).replace(/^(T|Y)/, (c) => c.toLowerCase())}`
      : due
        ? `due ${due.label.replace(/^(T|Y)/, (c) => c.toLowerCase())}`
        : "no date";
  const text = project ? `${project.name}, ${when}` : when;
  return text[0].toUpperCase() + text.slice(1);
}

function buildMenu(
  {
    task,
    keys,
    onOpen,
    openLabel = "Open",
    onAddStep,
    selection,
    extra,
    position,
    hideHeader,
    onDeleted,
    opensTimer = true,
  }: TaskMenuOptions,
  projects: ProjectRow[],
  parts: MenuParts,
  onManageLabels: () => void,
): MenuDef {
  const cap: Keys = KEYS[keys];
  const ids = [task.id];
  const closed = isClosed(task);
  const project = projects.find((p) => p.id === task.project_id);
  const focused = isInFocus(task.id)(usePomodoroStore.getState());
  const hasActive = projects.some((p) => p.status === "active") || !!project;
  const time = task.due_time?.slice(0, 5) ?? null;

  return {
    header: hideHeader
      ? undefined
      : {
          lead: <Plate icon={SquareCheckBig} tone={task.status === "done" ? "success" : "blue"} />,
          title: task.title || "Untitled",
          subtitle: subtitle(task, project, position),
        },
    tiles: [
      closed
        ? { label: "Reopen", icon: RotateCcw, keys: cap.done, onSelect: () => void changeStatus(ids, "todo") }
        : { label: "Done", icon: CircleCheck, keys: cap.done, onSelect: () => void changeStatus(ids, "done") },
      {
        label: "Star",
        icon: Star,
        keys: cap.star,
        checked: !!task.is_starred,
        onSelect: () => void useTaskStore.getState().toggleStar(task.id),
      },
      !closed && {
        label: focused ? "Stop focus" : "Focus",
        icon: Timer,
        keys: cap.focus,
        ...(focused && { checked: true }),
        onSelect: () => void toggleFocus(task.id, { showTimer: opensTimer }),
      },
    ],
    groups: [
      {
        items: [onOpen && { label: openLabel, icon: ExternalLink, keys: cap.open, takesFocus: true, onSelect: onOpen }],
      },
      {
        items: [
          {
            label: "Status",
            icon: Contrast,
            value: STATUSES.find((s) => s.value === task.status)?.label,
            groups: [{ items: statusItems(task.status, (status: TaskStatus) => void changeStatus(ids, status)) }],
          },
          {
            label: "Priority",
            icon: Flag,
            value: PRIORITIES.find((p) => p.value === task.priority)?.label,
            groups: [{ items: priorityItems(task.priority, (priority) => void changePriority(ids, priority)) }],
          },
          {
            label: "Due date",
            icon: CalendarDays,
            value: dueInfo(task)?.label ?? "No date",
            groups: [
              {
                items: quickDays()
                  .slice(0, 4)
                  .map(({ label, icon, date, value }) => {
                    const day = date.format("YYYY-MM-DD");
                    return {
                      label,
                      icon,
                      value,
                      checked: day === task.due_date,
                      onSelect: () => void changeDue(ids, { due_date: day }),
                    };
                  }),
              },
              {
                items: [
                  {
                    label: "Pick a date",
                    icon: CalendarDays,
                    panel: (
                      <ClosingPanel Item={parts.Item} focus='[role="gridcell"] [tabindex="0"]'>
                        {(close) => (
                          <DatePanel
                            value={task.due_date}
                            clearable={false}
                            onSelect={(date) => {
                              close();
                              void changeDue(ids, { due_date: date });
                            }}
                          />
                        )}
                      </ClosingPanel>
                    ),
                  },
                  {
                    label: "Pick a time",
                    icon: Clock,
                    value: time,
                    panel: (
                      <ClosingPanel Item={parts.Item}>
                        {(close) => (
                          <DueTime
                            time={time}
                            onDone={close}
                            // A time needs a day
                            onSave={(due_time) =>
                              void changeDue(ids, {
                                due_time,
                                ...(!task.due_date && due_time && { due_date: today() }),
                              })
                            }
                          />
                        )}
                      </ClosingPanel>
                    ),
                  },
                ],
              },
              {
                items: [
                  !!task.due_date && {
                    label: "No date",
                    icon: CalendarX,
                    onSelect: () => void changeDue(ids, { due_date: null }),
                  },
                ],
              },
            ],
          },
          {
            label: "Labels",
            icon: Tag,
            value: <LabelNames taskId={task.id} />,
            panel: <LabelPanel taskId={task.id} parts={parts} onManage={onManageLabels} />,
          },
          {
            label: "Move to project",
            icon: Folder,
            value: project?.name,
            ...(hasActive
              ? {
                  groups: projectGroups(projects, task.project_id, (next) => {
                    if (next?.id !== (task.project_id ?? undefined)) void moveToProject(ids, next);
                  }),
                }
              : { reason: "Create a project first" }),
          },
        ],
      },
      {
        items: [
          onAddStep &&
            !closed &&
            task.depth < 2 && { label: "Add a step", icon: Plus, takesFocus: true, onSelect: onAddStep },
          selection && {
            label: selection.selected ? "Deselect" : "Select",
            icon: ListChecks,
            onSelect: selection.toggle,
          },
          extra,
        ],
      },
    ],
    danger: [
      {
        label: "Delete task",
        icon: Trash2,
        keys: cap.delete,
        onSelect: () => void askDeleteTasks([task]).then((deleted) => deleted && onDeleted?.()),
      },
    ],
  };
}

/** Labels that a menu needs, also on screens that don't show any */
const loadLabelData = (taskId: string) => {
  const { loadLabels, loadTaskMeta } = useTaskStore.getState();
  void loadLabels();
  loadTaskMeta([taskId]);
};

const NO_LABELS: LabelRow[] = [];
export const useLabelsOf = (taskId: string) => useTaskStore((s) => s.taskLabels.get(taskId)) ?? NO_LABELS;

function LabelNames({ taskId }: { taskId: string }) {
  return useLabelsOf(taskId)
    .map((l) => l.name)
    .join(", ");
}

export interface MenuParts {
  Item: typeof DropdownMenuItem;
  Separator: ComponentType;
}
export const DROPDOWN: MenuParts = { Item: DropdownMenuItem, Separator: DropdownMenuSeparator };
const CONTEXT: MenuParts = { Item: ContextMenuItem as typeof DropdownMenuItem, Separator: ContextMenuSeparator };

/** Find, set, and create labels. Stays open, because a task can have more than one. */
export function LabelPanel({
  taskId,
  parts: { Item, Separator },
  onManage,
}: {
  taskId: string;
  parts: MenuParts;
  onManage: () => void;
}) {
  const labels = useTaskStore((s) => s.labels);
  const set = useLabelsOf(taskId);
  const { toggleTaskLabel, createLabel } = useTaskStore.getState();
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const name = query.trim();
  const found = labels.filter((l) => l.name.toLowerCase().includes(name.toLowerCase()));
  const isNew = !!name && !labels.some((l) => l.name.toLowerCase() === name.toLowerCase());

  const create = async () => {
    if (creating) return;
    setCreating(true);
    try {
      await toggleTaskLabel(taskId, await createLabel({ name }));
      setQuery("");
    } catch (err) {
      toastError("Couldn't add the label", err);
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="w-52">
      <MenuSearch
        autoFocus
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Find or create"
        aria-label="Find or create a label"
        maxLength={60}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
          e.preventDefault();
          if (found.length > 0 && name) void toggleTaskLabel(taskId, found[0]);
          else if (isNew) void create();
        }}
      />
      {found.map((label) => (
        <Item
          key={label.id}
          icon={<Dot color={label.color} className="size-2.5" />}
          checked={set.some((l) => l.id === label.id)}
          mark="checkbox"
          onSelect={(e) => {
            e.preventDefault();
            void toggleTaskLabel(taskId, label);
          }}
        >
          {label.name}
        </Item>
      ))}
      {isNew && (
        <Item
          icon={Plus}
          keys={found.length === 0 ? "↩" : undefined}
          running={creating}
          onSelect={(e) => {
            e.preventDefault();
            void create();
          }}
        >
          {creating ? "Creating" : `Create “${name}”`}
        </Item>
      )}
      {(found.length > 0 || isNew) && <Separator />}
      <Item icon={SlidersHorizontal} onSelect={onManage}>
        Manage labels
      </Item>
    </div>
  );
}

/** Own content of a submenu that closes the whole menu when it is done */
function ClosingPanel({
  Item,
  focus,
  children,
}: {
  Item: MenuParts["Item"];
  /** What gets the focus when it opens */
  focus?: string;
  children: (close: () => void) => ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const item = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focus) root.current?.querySelector<HTMLElement>(focus)?.focus();
  }, [focus]);
  return (
    <div ref={root}>
      {children(() => item.current?.click())}
      {/* Radix closes a menu only when one of its items is chosen */}
      <Item ref={item} hidden className="hidden" />
    </div>
  );
}

/** Saves once: when the panel is done, or left after a change. */
function DueTime({
  time,
  onSave,
  onDone,
}: {
  time: string | null;
  onSave: (time: string | null) => void;
  onDone: () => void;
}) {
  const [value, setValue] = useState(time);
  const latest = useRef({ value, onSave });
  latest.current.onSave = onSave;
  useEffect(
    () => () => {
      const { value, onSave } = latest.current;
      if (value !== time) onSave(value);
    },
    [], // eslint-disable-line react-hooks/exhaustive-deps
  );
  return (
    <TimePanel
      value={value}
      clearable={!!time}
      onDone={onDone}
      onChange={(next) => {
        latest.current.value = next;
        setValue(next);
      }}
    />
  );
}

/** Follows the projects and the timer, so an open menu is never behind */
function useTaskMenu(options: TaskMenuOptions, parts: MenuParts) {
  const projects = useAllProjects();
  usePomodoroStore(isInFocus(options.task.id));
  const [managing, setManaging] = useState(false);
  return {
    menu: () => buildMenu(options, projects, parts, () => setManaging(true)),
    dialog: managing && <LabelsDialog onClose={() => setManaging(false)} />,
  };
}

/** The menu of a right click on a task. The child is what gets clicked. */
export function TaskContextMenu({
  children,
  disabled,
  ...options
}: TaskMenuOptions & { children: ReactElement; disabled?: boolean }) {
  const { menu, dialog } = useTaskMenu(options, CONTEXT);
  return (
    <>
      <ContextMenu onOpenChange={(open) => open && loadLabelData(options.task.id)}>
        <ContextMenuTrigger asChild disabled={disabled}>
          {children}
        </ContextMenuTrigger>
        {/* A narrow window has no room on either side of the pointer */}
        <ContextMenuContent className={cn("w-64", window.innerWidth < 560 && "popup-centered")} menu={menu} />
      </ContextMenu>
      {dialog}
    </>
  );
}

/** The same menu behind three dots */
export function TaskMenuButton({
  className,
  size = "icon-xs",
  ...options
}: TaskMenuOptions & { className?: string; size?: "icon-xs" | "icon-sm" }) {
  const { menu, dialog } = useTaskMenu(options, DROPDOWN);
  return (
    <>
      <DropdownMenu onOpenChange={(open) => open && loadLabelData(options.task.id)}>
        <Tip label="More actions">
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size={size}
              aria-label={options.hideHeader ? "More actions" : `Actions for ${options.task.title || "Untitled"}`}
              className={cn("aria-expanded:bg-track aria-expanded:opacity-100", className)}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
            >
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
        </Tip>
        <DropdownMenuContent align="end" className="w-64" menu={menu} />
      </DropdownMenu>
      {dialog}
    </>
  );
}
