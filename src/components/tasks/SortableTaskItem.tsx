import type { ComponentProps, ReactNode } from "react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical } from "lucide-react";
import { cn } from "@/lib/utils";
import { TaskItem } from "./TaskItem";

/** A task row that can be dragged to another place. `children` go at its end. */
export function SortableTaskItem({
  children,
  ...item
}: ComponentProps<typeof TaskItem> & { children?: ReactNode }) {
  const { task } = item;
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: task.id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(isDragging && "z-50 opacity-50")}
    >
      <div className="group relative flex items-center">
        {/* Drag handle */}
        <button
          {...attributes}
          {...listeners}
          className="flex h-6 w-4 shrink-0 cursor-grab items-center justify-center text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 active:cursor-grabbing"
          tabIndex={-1}
          aria-label={`Move ${task.title}`}
        >
          <GripVertical className="size-3.5" />
        </button>

        <div className="min-w-0 flex-1">
          <TaskItem {...item} />
        </div>
        {children}
      </div>
    </div>
  );
}
