import { useId, useState, type RefObject } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { CornerDownLeft, Folder, Plus, X } from "lucide-react";
import { popupRow, popupSurface } from "@/components/ui/menu";
import { EASE_LEAVE, EASE_OUT } from "@/components/ui/motion";
import { ProjectDot as ListDot } from "@/components/projects/ProjectDot";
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

  const isListOpen = mentionQuery !== null && (matches.length > 0 || mentionQuery.trim() !== "");
  const listId = useId();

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
      <AnimatePresence>
        {isListOpen && (
          <motion.div
            id={listId}
            role="listbox"
            aria-label="Projects"
            initial={{ opacity: 0, y: 6, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, scale: 0.97, transition: { duration: 0.12, ease: EASE_LEAVE } }}
            transition={{ duration: 0.26, ease: EASE_OUT }}
            // Keeps the focus in the field
            onMouseDown={(e) => e.preventDefault()}
            className={cn(
              popupSurface(),
              "absolute inset-x-0 bottom-full mb-1.5 max-h-48 origin-bottom-left overflow-y-auto p-1.5",
            )}
          >
            {matches.map((p, i) => (
              <div
                key={p.id}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === mentionIndex}
                onPointerMove={() => setMentionIndex(i)}
                onClick={() => selectProject(p)}
                className={cn(popupRow, i === mentionIndex && "bg-blue-soft")}
              >
                <ListDot color={p.color} />
                <span className="min-w-0 flex-1 truncate">{p.name}</span>
                {i === mentionIndex && <CornerDownLeft className="size-3.5 text-ink-2" />}
              </div>
            ))}
            {matches.length === 0 && (
              <p role="status" className={cn(popupRow, "text-muted-foreground")}>
                <Folder />
                <span className="min-w-0 flex-1 truncate">No project called “{mentionQuery.trim()}”</span>
              </p>
            )}
          </motion.div>
        )}
      </AnimatePresence>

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
            <ProjectDot color={project.color} />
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
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={isListOpen}
          aria-controls={isListOpen ? listId : undefined}
          aria-activedescendant={isListOpen && matches.length > 0 ? `${listId}-${mentionIndex}` : undefined}
          aria-keyshortcuts="n"
          placeholder={project ? "Task title" : focused ? "Add a task, @ for a project" : "Add a task"}
          className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-ink-2"
        />
        {!active && <kbd className={cn(CAPTION, "font-sans font-semibold text-ink-2")}>N</kbd>}
      </div>
    </div>
  );
}
