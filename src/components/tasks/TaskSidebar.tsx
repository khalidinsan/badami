import { useState, type ReactNode } from "react";
import {
  Inbox,
  Star,
  CalendarCheck,
  CalendarClock,
  CalendarRange,
  AlertCircle,
  FolderKanban,
  Tag,
  CheckSquare,
  ChevronRight,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useTaskStore } from "@/stores/taskStore";
import type { ProjectRow, LabelRow } from "@/types/db";
import type { SmartListType } from "@/types/task";

interface SmartListDef {
  type: SmartListType;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

const SMART_LISTS: SmartListDef[] = [
  { type: "inbox", label: "Inbox", icon: Inbox },
  { type: "starred", label: "Starred", icon: Star },
  { type: "today", label: "Today", icon: CalendarCheck },
  { type: "tomorrow", label: "Tomorrow", icon: CalendarClock },
  { type: "next7days", label: "Next 7 days", icon: CalendarRange },
  { type: "overdue", label: "Overdue", icon: AlertCircle },
];

interface TaskSidebarProps {
  labels: LabelRow[];
  projects: ProjectRow[];
  activeFilter: {
    smart_list?: SmartListType;
    project_id?: string;
    label_id?: string;
  };
  onSelectSmartList: (list: SmartListType | undefined) => void;
  onSelectProject: (projectId: string | undefined) => void;
  onSelectLabel: (labelId: string | undefined) => void;
  isDraggingTask?: boolean;
  dragHoverProjectId?: string | null;
}

export function TaskSidebar({
  labels,
  projects,
  activeFilter,
  onSelectSmartList,
  onSelectProject,
  onSelectLabel,
  isDraggingTask = false,
  dragHoverProjectId,
}: TaskSidebarProps) {
  const smartListCounts = useTaskStore((s) => s.smartListCounts);
  const isAllActive = !activeFilter.smart_list && !activeFilter.project_id && !activeFilter.label_id;

  return (
    <aside aria-label="Task lists" className="sidebar-scroll h-full w-52 shrink-0 space-y-4 pr-1 pb-24 pl-6">
      <div className="space-y-0.5">
        <SidebarItem
          icon={CheckSquare}
          label="All tasks"
          active={isAllActive}
          onClick={() => onSelectSmartList(undefined)}
        />
        {SMART_LISTS.map((sl) => {
          const count = smartListCounts[sl.type] ?? 0;
          return (
            <SidebarItem
              key={sl.type}
              icon={sl.icon}
              label={sl.label}
              active={activeFilter.smart_list === sl.type}
              count={count}
              urgent={sl.type === "overdue" && count > 0}
              onClick={() => onSelectSmartList(sl.type)}
            />
          );
        })}
      </div>

      {projects.length > 0 && (
        <SidebarSection title="Projects">
          {projects.map((p) => (
            <div
              key={p.id}
              data-droppable-project={isDraggingTask ? p.id : undefined}
              className={cn(
                "rounded-xl transition-colors",
                isDraggingTask && "cursor-copy ring-1 ring-input ring-inset",
                isDraggingTask && dragHoverProjectId === p.id && "bg-blue-soft ring-primary/50",
              )}
            >
              <SidebarItem
                icon={FolderKanban}
                label={p.name}
                active={activeFilter.project_id === p.id}
                onClick={() => {
                  if (!isDraggingTask)
                    onSelectProject(activeFilter.project_id === p.id ? undefined : p.id);
                }}
              />
            </div>
          ))}
          {/* Last, so the projects stay where they are when a drag starts */}
          {isDraggingTask && (
            <div
              data-droppable-project="__inbox__"
              className={cn(
                "flex h-8 items-center gap-2 rounded-xl px-2.5 text-[13px] ring-1 transition-colors ring-inset",
                dragHoverProjectId === "__inbox__"
                  ? "bg-blue-soft text-blue-ink ring-primary/50"
                  : "text-ink-2 ring-input",
              )}
            >
              <Inbox className="size-4 shrink-0" />
              <span>Move to Inbox</span>
            </div>
          )}
        </SidebarSection>
      )}

      {labels.length > 0 && (
        <SidebarSection title="Labels">
          {labels.map((label) => (
            <SidebarItem
              key={label.id}
              icon={Tag}
              label={label.name}
              active={activeFilter.label_id === label.id}
              dot={label.color}
              onClick={() => onSelectLabel(activeFilter.label_id === label.id ? undefined : label.id)}
            />
          ))}
        </SidebarSection>
      )}
    </aside>
  );
}

function SidebarSection({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(true);
  return (
    <section>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="mb-1 flex h-6 w-full items-center gap-1 rounded-md px-2.5 text-[11px] font-semibold text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        {title}
        <ChevronRight className={cn("size-3 transition-transform", open && "rotate-90")} />
      </button>
      {open && <div className="space-y-0.5">{children}</div>}
    </section>
  );
}

interface SidebarItemProps {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  active?: boolean;
  count?: number;
  urgent?: boolean;
  /** Color of a dot that replaces the icon */
  dot?: string;
  onClick: () => void;
}

function SidebarItem({ icon: Icon, label, active, count, urgent, dot, onClick }: SidebarItemProps) {
  return (
    <button
      type="button"
      aria-current={active || undefined}
      onClick={onClick}
      className={cn(
        "flex h-8 w-full items-center gap-2 rounded-xl px-2.5 text-left text-[13px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
        active ? "bg-card font-semibold text-blue-ink dark:bg-blue-soft" : "text-ink-2 hover:bg-card/70 hover:text-foreground",
      )}
    >
      {dot ? (
        <span className="mx-[3px] size-2.5 shrink-0 rounded-full" style={{ backgroundColor: dot }} />
      ) : (
        <Icon className="size-4 shrink-0" />
      )}
      <span className="flex-1 truncate">{label}</span>
      {count !== undefined && count > 0 && (
        <span
          className={cn(
            "flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] font-semibold tabular-nums",
            urgent ? "bg-danger-soft text-danger-ink" : active ? "text-blue-ink" : "bg-track text-ink-2",
          )}
        >
          {count}
        </span>
      )}
    </button>
  );
}
