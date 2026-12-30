import { useState, type RefObject } from "react";
import { Plus, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { usePlanningStore } from "@/stores/planningStore";
import { today } from "@/lib/dateUtils";
import type { ProjectRow } from "@/types/db";
import { CAPTION, ProjectDot } from "./parts";

interface QuickAddTaskProps {
  projects: ProjectRow[];
  /** The project of a new task until the user picks another */
  defaultProject?: ProjectRow;
  onAdded: (projectId: string | null) => void;
  inputRef: RefObject<HTMLInputElement | null>;
}

/** The text after an @ that starts a word, or null. */
function findMention(text: string): string | null {
  const at = text.lastIndexOf("@");
  if (at === -1 || (at > 0 && text[at - 1] !== " ")) return null;
  return text.slice(at + 1);
}

export function QuickAddTask({ projects, defaultProject, onAdded, inputRef }: QuickAddTaskProps) {
  const [text, setText] = useState("");
  // Undefined until the user picks or removes a project
  const [picked, setPicked] = useState<ProjectRow | null>();
  const [focused, setFocused] = useState(false);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [adding, setAdding] = useState(false);

  const active = focused || text !== "" || picked != null;
  const project = picked === undefined ? (active ? defaultProject : undefined) : picked;
  const matches =
    mentionQuery === null
      ? []
      : projects.filter((p) => p.name.toLowerCase().includes(mentionQuery.toLowerCase())).slice(0, 5);

  const clear = () => {
    setText("");
    setPicked(undefined);
    setMentionQuery(null);
  };
  const leave = () => {
    clear();
    inputRef.current?.blur();
  };

  const selectProject = (chosen: ProjectRow) => {
    setText(text.slice(0, text.lastIndexOf("@")).trimEnd());
    setPicked(chosen);
    setMentionQuery(null);
    inputRef.current?.focus();
  };

  const handleAdd = async () => {
    const title = text.trim();
    if (!title) return leave();
    if (adding) return;
    setAdding(true);
    const projectId = project?.id ?? null;
    const added = await usePlanningStore.getState().createNote(today(), title, projectId);
    setAdding(false);
    // The text stays when it failed, so the user can try again.
    if (!added) return;
    clear();
    onAdded(projectId);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (matches.length > 0) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const step = e.key === "ArrowDown" ? 1 : -1;
        setMentionIndex((i) => Math.min(Math.max(i + step, 0), matches.length - 1));
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        selectProject(matches[mentionIndex]);
        return;
      }
    }
    if (e.key === "Enter") void handleAdd();
    if (e.key === "Escape") {
      // Only leaves this field, not the open task
      e.stopPropagation();
      if (mentionQuery !== null) setMentionQuery(null);
      else leave();
    }
  };

  return (
    <div className="relative shrink-0">
      {matches.length > 0 && (
        <div className="elev-pop absolute inset-x-0 bottom-full z-50 mb-1.5 max-h-40 overflow-y-auto rounded-2xl bg-popover p-1.5">
          {matches.map((p, i) => (
            <button
              key={p.id}
              onMouseDown={(e) => {
                e.preventDefault(); // Keeps the focus in the field
                selectProject(p);
              }}
              className={cn(
                "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-xs hover:bg-accent",
                i === mentionIndex && "bg-accent",
              )}
            >
              <ProjectDot color={p.color} />
              <span className="truncate">{p.name}</span>
            </button>
          ))}
        </div>
      )}

      <div
        onClick={() => inputRef.current?.focus()}
        className="elev-card flex h-10 cursor-text items-center gap-2 rounded-full bg-card px-3.5 text-xs outline-primary focus-within:outline-2"
      >
        <Plus aria-hidden className="size-4 shrink-0 text-blue-ink" />
        {project && (
          <span
            className={cn(
              CAPTION,
              "flex max-w-[45%] shrink-0 items-center gap-1 rounded-full bg-blue-soft py-0.5 pr-1 pl-2 font-semibold text-blue-ink",
            )}
          >
            <span className="truncate">{project.name}</span>
            <button
              type="button"
              aria-label="Remove project"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setPicked(null)}
              className="grid size-4 shrink-0 place-items-center rounded-full hover:bg-primary/20"
            >
              <X className="size-3" />
            </button>
          </span>
        )}
        <input
          ref={inputRef}
          value={text}
          readOnly={adding}
          onChange={(e) => {
            setText(e.target.value);
            setMentionQuery(findMention(e.target.value));
            setMentionIndex(0);
          }}
          onKeyDown={handleKeyDown}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            setMentionQuery(null);
            if (!text.trim()) clear();
          }}
          aria-label="New task"
          aria-keyshortcuts="n"
          placeholder={project ? "Task title" : focused ? "Add a task, @ for a project" : "Add a task"}
          className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-ink-2"
        />
        {!active && <kbd className={cn(CAPTION, "font-sans font-semibold text-ink-2")}>N</kbd>}
      </div>
    </div>
  );
}
